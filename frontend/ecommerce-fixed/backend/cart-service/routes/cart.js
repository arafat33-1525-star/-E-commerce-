const express = require('express');
const { body, param, validationResult } = require('express-validator');
const axios = require('axios');
const Cart = require('../models/Cart');
const auth = require('../middleware/auth');

const router = express.Router();

// Validation middleware
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  next();
};

// Product Service URL
const PRODUCT_SERVICE_URL = process.env.PRODUCT_SERVICE_URL || 'http://localhost:3002';

// Axios instance with timeout for inter-service calls
const productApi = axios.create({
  baseURL: PRODUCT_SERVICE_URL,
  timeout: 5000
});

// Helper function to get product details
const getProductDetails = async (productId) => {
  try {
    const response = await productApi.get(`/api/products/${productId}`);
    return response.data;
  } catch (error) {
    console.error('Error fetching product details:', error.message);
    return null;
  }
};

// All routes require authentication
router.use(auth);

// @route   GET /api/cart
// @desc    Get authenticated user's cart
// @access  Private
router.get('/', async (req, res) => {
  try {
    let cart = await Cart.findOne({ userId: req.user.userId });

    if (!cart) {
      cart = new Cart({ userId: req.user.userId });
      await cart.save();
    }

    res.json(cart);
  } catch (error) {
    console.error('Get cart error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   POST /api/cart/items
// @desc    Add item to cart
// @access  Private
router.post('/items', [
  body('productId').isMongoId().withMessage('Valid product ID is required'),
  body('quantity').optional().isInt({ min: 1 }).withMessage('Quantity must be at least 1')
], validate, async (req, res) => {
  try {
    const { productId, quantity = 1 } = req.body;

    // Get product details from Product Service
    const product = await getProductDetails(productId);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    // Check if product has enough stock
    if (product.inventory?.stock < quantity) {
      return res.status(400).json({
        message: 'Insufficient stock',
        availableStock: product.inventory?.stock || 0
      });
    }

    // Get or create cart
    let cart = await Cart.findOne({ userId: req.user.userId });
    if (!cart) {
      cart = new Cart({ userId: req.user.userId });
    }

    // Add item to cart
    const productDetails = {
      name: product.name,
      image: product.images?.[0]?.url || '',
      sku: product.inventory?.sku
    };

    cart.addItem(productId, quantity, product.price, productDetails);
    await cart.save();

    res.json({
      message: 'Item added to cart successfully',
      cart
    });

  } catch (error) {
    console.error('Add to cart error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   PUT /api/cart/items/:productId
// @desc    Update item quantity in cart
// @access  Private
router.put('/items/:productId', [
  param('productId').isMongoId(),
  body('quantity').isInt({ min: 0 }).withMessage('Quantity must be a non-negative integer')
], validate, async (req, res) => {
  try {
    const { quantity } = req.body;

    // If quantity > 0, check stock
    if (quantity > 0) {
      const product = await getProductDetails(req.params.productId);
      if (!product) {
        return res.status(404).json({ message: 'Product not found' });
      }

      if (product.inventory?.stock < quantity) {
        return res.status(400).json({
          message: 'Insufficient stock',
          availableStock: product.inventory?.stock || 0
        });
      }
    }

    const cart = await Cart.findOne({ userId: req.user.userId });
    if (!cart) {
      return res.status(404).json({ message: 'Cart not found' });
    }

    cart.updateItemQuantity(req.params.productId, quantity);
    await cart.save();

    res.json({
      message: 'Cart updated successfully',
      cart
    });

  } catch (error) {
    console.error('Update cart error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   DELETE /api/cart/items/:productId
// @desc    Remove item from cart
// @access  Private
router.delete('/items/:productId', [
  param('productId').isMongoId()
], validate, async (req, res) => {
  try {
    const cart = await Cart.findOne({ userId: req.user.userId });
    if (!cart) {
      return res.status(404).json({ message: 'Cart not found' });
    }

    cart.removeItem(req.params.productId);
    await cart.save();

    res.json({
      message: 'Item removed from cart successfully',
      cart
    });

  } catch (error) {
    console.error('Remove from cart error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   DELETE /api/cart
// @desc    Clear entire cart
// @access  Private
router.delete('/', async (req, res) => {
  try {
    const cart = await Cart.findOne({ userId: req.user.userId });
    if (!cart) {
      return res.status(404).json({ message: 'Cart not found' });
    }

    cart.clearCart();
    await cart.save();

    res.json({
      message: 'Cart cleared successfully',
      cart
    });

  } catch (error) {
    console.error('Clear cart error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// @route   POST /api/cart/validate
// @desc    Validate cart items (check stock, prices)
// @access  Private
router.post('/validate', async (req, res) => {
  try {
    const cart = await Cart.findOne({ userId: req.user.userId });
    if (!cart || cart.items.length === 0) {
      return res.status(400).json({ message: 'Cart is empty' });
    }

    const validationResults = [];
    let isValid = true;

    for (const item of cart.items) {
      const product = await getProductDetails(item.productId);

      if (!product) {
        validationResults.push({
          productId: item.productId,
          error: 'Product not found',
          action: 'remove'
        });
        isValid = false;
      } else if (product.inventory?.stock < item.quantity) {
        validationResults.push({
          productId: item.productId,
          error: 'Insufficient stock',
          availableStock: product.inventory?.stock || 0,
          requestedQuantity: item.quantity,
          action: 'update_quantity'
        });
        isValid = false;
      } else if (product.price !== item.price) {
        validationResults.push({
          productId: item.productId,
          error: 'Price changed',
          oldPrice: item.price,
          newPrice: product.price,
          action: 'update_price'
        });
        isValid = false;
      }
    }

    res.json({
      isValid,
      validationResults,
      cart
    });

  } catch (error) {
    console.error('Validate cart error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

module.exports = router;