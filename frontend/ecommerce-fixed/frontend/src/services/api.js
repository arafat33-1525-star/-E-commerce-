import axios from 'axios';

// API base URLs for each microservice
const API_GATEWAYS = {
  user: process.env.REACT_APP_USER_SERVICE_URL || 'http://localhost:3001',
  product: process.env.REACT_APP_PRODUCT_SERVICE_URL || 'http://localhost:3002',
  cart: process.env.REACT_APP_CART_SERVICE_URL || 'http://localhost:3003',
  order: process.env.REACT_APP_ORDER_SERVICE_URL || 'http://localhost:3004',
};

// Create axios instances for each service
const createApiInstance = (baseURL) => {
  const instance = axios.create({
    baseURL,
    timeout: 10000,
  });

  // Add auth token to requests
  instance.interceptors.request.use(
    (config) => {
      const token = localStorage.getItem('token');
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
      return config;
    },
    (error) => Promise.reject(error)
  );

  // Handle auth errors
  instance.interceptors.response.use(
    (response) => response,
    (error) => {
      if (error.response?.status === 401) {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.href = '/login';
      }
      return Promise.reject(error);
    }
  );

  return instance;
};

// API instances
export const userApi = createApiInstance(API_GATEWAYS.user);
export const productApi = createApiInstance(API_GATEWAYS.product);
export const cartApi = createApiInstance(API_GATEWAYS.cart);
export const orderApi = createApiInstance(API_GATEWAYS.order);

// User Service APIs
export const authService = {
  register: (data) => userApi.post('/api/auth/register', data),
  login: (data) => userApi.post('/api/auth/login', data),
  getProfile: () => userApi.get('/api/auth/me'),
  updateProfile: (data) => userApi.put('/api/users/profile', data),
};

// Product Service APIs
export const productService = {
  getProducts: (params) => productApi.get('/api/products', { params }),
  getProduct: (id) => productApi.get(`/api/products/${id}`),
  getCategories: () => productApi.get('/api/categories'),
  createProduct: (data) => productApi.post('/api/products', data),
  updateProduct: (id, data) => productApi.put(`/api/products/${id}`, data),
  deleteProduct: (id) => productApi.delete(`/api/products/${id}`),
};

// Cart Service APIs (now using authenticated user's cart)
export const cartService = {
  getCart: () => cartApi.get('/api/cart'),
  addToCart: (data) => cartApi.post('/api/cart/items', data),
  updateCartItem: (productId, data) => cartApi.put(`/api/cart/items/${productId}`, data),
  removeFromCart: (productId) => cartApi.delete(`/api/cart/items/${productId}`),
  clearCart: () => cartApi.delete('/api/cart'),
  validateCart: () => cartApi.post('/api/cart/validate'),
};

// Order Service APIs
export const orderService = {
  getUserOrders: (params) => orderApi.get('/api/orders/user', { params }),
  getOrder: (id) => orderApi.get(`/api/orders/${id}`),
  createOrder: (data) => orderApi.post('/api/orders', data),
  updateOrderStatus: (id, data) => orderApi.put(`/api/orders/${id}/status`, data),
  cancelOrder: (id, data) => orderApi.delete(`/api/orders/${id}`, { data }),
  processPayment: (data) => orderApi.post('/api/payments/process', data),
  getPaymentDetails: (orderId) => orderApi.get(`/api/payments/order/${orderId}`),
};

// Helper function to handle API errors
export const handleApiError = (error) => {
  if (error.response) {
    // Server responded with error status
    return error.response.data.message || 'An error occurred';
  } else if (error.request) {
    // Request was made but no response received
    return 'Network error. Please check your connection.';
  } else {
    // Something else happened
    return 'An unexpected error occurred';
  }
};