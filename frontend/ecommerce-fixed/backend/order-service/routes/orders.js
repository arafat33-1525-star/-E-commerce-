const express = require('express');
const { body, param, query, validationResult } = require('express-validator');
const axios = require('axios');
const Order = require('../models/Order');
const { auth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// Service URLs
const CART_SERVICE_URL = process.env.CART_SERVICE_URL || 'http://localhost:3003';
const PRODUCT_SERVICE_URL = process.env.PRODUCT_SERVICE_URL || 'http://localhost:3002';

// Axios instances with timeouts
const cartApi = axios.create({
  baseURL: CART_SERVICE_URL,
  timeout: 5000
});

const productApi = axios.create({
  baseURL: PRODUCT_SERVICE_URL,
  timeout: 5000
});

// Validation middleware
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  next();
};

// Helper function to get cart details
const getCartDetails = async (userId) => {
  try {
    const response = await cartApi.get('/api/cart');
    return response.data;
  } catch (error) {
    console.error('Error fetching cart details:', error.message);
    return null;
  }
};

// Helper function to update product stock atomically
const updateProductStock = async (productId, quantity, operation = 'subtract') => {
  try {
    await productApi.post(`/api/products/${productId}/stock`, {
      stock: quantity,
      operation
    });
    return true;
  } catch (error) {
    console.error('Error updating product stock:', error.message);
    return false;
  }
};

// Helper function to clear cart
const clearCart = async () => {
  try {
    await cartApi.delete('/api/cart');
    return true;
  } catch (error) {
    console.error('Error clearing cart:', error.message);
    return false;
  }
};

// @route   GET /api/orders/user
// @desc    Get authenticated user's orders
// @access  Private
router.get('/user', auth, [
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 50 }),
  query('status').optional().isIn(['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded'])
], validate, async (req, res) => {
  try {
    const { page = 1, limit = 10, status } = req.query;

    const filter = { userId: req.user.userId };
    if (status) filter.status = status;

    const orders = await Order.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit * 1)
      .skip((page - 1) * limit)
      .exec();

    const total = await Order.countDocuments(filter);

    res.json({
      orders,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      total
    });

  } catch (error) {
    console.error('Get orders error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   GET /api/orders/:id
// @desc    Get single order
// @access  Private
router.get('/:id', auth, [
  param('id').isMongoId()
], validate, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    // Check if user owns the order or is admin
    if (order.userId.toString() !== req.user.userId && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Access denied' });
    }

    res.json(order);
  } catch (error) {
    console.error('Get order error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST /api/orders
// @desc    Create new order
// @access  Private
router.post('/', auth, [
  body('shippingAddress.firstName').trim().notEmpty().withMessage('First name is required'),
  body('shippingAddress.lastName').trim().notEmpty().withMessage('Last name is required'),
  body('shippingAddress.street').trim().notEmpty().withMessage('Street address is required'),
  body('shippingAddress.city').trim().notEmpty().withMessage('City is required'),
  body('shippingAddress.state').trim().notEmpty().withMessage('State is required'),
  body('shippingAddress.zipCode').trim().notEmpty().withMessage('Zip code is required'),
  body('shippingAddress.country').trim().notEmpty().withMessage('Country is required'),
  body('paymentMethod').isIn(['credit_card', 'debit_card', 'paypal', 'bank_transfer', 'cash_on_delivery']).withMessage('Invalid payment method'),
  body('shippingMethod').optional().isIn(['standard', 'express', 'overnight']).withMessage('Invalid shipping method'),
  body('customerNotes').optional().trim()
], validate, async (req, res) => {
  try {
    // Get cart details
    const cart = await getCartDetails(req.user.userId);
    if (!cart || cart.items.length === 0) {
      return res.status(400).json({ message: 'Cart is empty' });
    }

    // Validate cart items (check stock, prices)
    const validationResponse = await cartApi.post('/api/cart/validate');
    if (!validationResponse.data.isValid) {
      return res.status(400).json({
        message: 'Cart validation failed',
        validationResults: validationResponse.data.validationResults
      });
    }

    // Calculate shipping and tax
    const shipping = calculateShipping(req.body.shippingMethod || 'standard', cart.totalPrice);
    const tax = calculateTax(cart.totalPrice, req.body.shippingAddress.state);

    // Reserve stock for all items atomically
    const stockReservationResults = [];
    for (const item of cart.items) {
      const success = await updateProductStock(item.productId, item.quantity, 'subtract');
      stockReservationResults.push({ productId: item.productId, success });

      if (!success) {
        // Rollback previous reservations
        for (const prevResult of stockReservationResults) {
          if (prevResult.success) {
            await updateProductStock(prevResult.productId, item.quantity, 'add');
          }
        }
        return res.status(400).json({ message: 'Failed to reserve stock for one or more items' });
      }
    }

    // Create order
    const order = new Order({
      userId: req.user.userId,
      items: cart.items.map(item => ({
        productId: item.productId,
        quantity: item.quantity,
        price: item.price,
        productDetails: item.productDetails
      })),
      pricing: {
        subtotal: cart.totalPrice,
        tax,
        shipping,
        total: cart.totalPrice + tax + shipping
      },
      shippingAddress: req.body.shippingAddress,
      billingAddress: req.body.billingAddress || req.body.shippingAddress,
      paymentMethod: req.body.paymentMethod,
      shipping: {
        method: req.body.shippingMethod || 'standard',
        estimatedDelivery: calculateEstimatedDelivery(req.body.shippingMethod || 'standard')
      },
      customerNotes: req.body.customerNotes
    });

    await order.save();

    // Clear the cart
    await clearCart();

    res.status(201).json({
      message: 'Order created successfully',
      order
    });

  } catch (error) {
    console.error('Create order error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   PUT /api/orders/:id/status
// @desc    Update order status
// @access  Admin
router.put('/:id/status', auth, requireAdmin, [
  param('id').isMongoId(),
  body('status').isIn(['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded']).withMessage('Invalid status'),
  body('trackingNumber').optional().trim(),
  body('carrier').optional().trim(),
  body('reason').optional().trim()
], validate, async (req, res) => {
  try {
    const { status, trackingNumber, carrier, reason } = req.body;

    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    if (status === 'shipped' && trackingNumber) {
      order.markAsShipped(trackingNumber, carrier);
    } else if (status === 'delivered') {
      order.markAsDelivered();
    } else if (status === 'cancelled') {
      order.cancelOrder(reason);

      // Restore product stock
      for (const item of order.items) {
        await updateProductStock(item.productId, item.quantity, 'add');
      }
    } else if (status === 'refunded') {
      order.status = 'refunded';
      order.paymentStatus = 'refunded';

      // Restore product stock for refunded items
      for (const item of order.items) {
        await updateProductStock(item.productId, item.quantity, 'add');
      }
    } else {
      order.status = status;
    }

    await order.save();

    res.json({
      message: 'Order status updated successfully',
      order
    });

  } catch (error) {
    console.error('Update order status error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   DELETE /api/orders/:id
// @desc    Cancel order
// @access  Private
router.delete('/:id', auth, [
  param('id').isMongoId(),
  body('reason').optional().trim()
], validate, async (req, res) => {
  try {
    const { reason = 'Cancelled by customer' } = req.body;

    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    // Check if user owns the order
    if (order.userId.toString() !== req.user.userId && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Access denied' });
    }

    // Only allow cancellation if order is not shipped
    if (['shipped', 'delivered'].includes(order.status)) {
      return res.status(400).json({
        message: 'Cannot cancel order that has already been shipped'
      });
    }

    order.cancelOrder(reason);
    await order.save();

    // Restore product stock
    for (const item of order.items) {
      await updateProductStock(item.productId, item.quantity, 'add');
    }

    res.json({
      message: 'Order cancelled successfully',
      order
    });

  } catch (error) {
    console.error('Cancel order error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Helper functions
function calculateShipping(method, subtotal) {
  const rates = {
    standard: subtotal > 50 ? 0 : 9.99,
    express: 19.99,
    overnight: 39.99
  };
  return rates[method] || rates.standard;
}

function calculateTax(subtotal, state) {
  const taxRates = {
    'CA': 0.0875,
    'NY': 0.08,
    'TX': 0.0625,
    'FL': 0.06
  };
  const rate = taxRates[state] || 0.05; // Default 5%
  return Math.round(subtotal * rate * 100) / 100;
}

function calculateEstimatedDelivery(method) {
  const days = {
    standard: 7,
    express: 3,
    overnight: 1
  };
  const deliveryDays = days[method] || 7;
  const deliveryDate = new Date();
  deliveryDate.setDate(deliveryDate.getDate() + deliveryDays);
  return deliveryDate;
}

module.exports = router;