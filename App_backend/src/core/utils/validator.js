/**
 * Validator utility for data validation
 */
class Validator {
  /**
   * Validate data against a schema
   * @param {Object} data - Data to validate
   * @param {Object} schema - Validation schema
   * @returns {Object} Validation result with isValid and errors properties
   */
  static validate(data, schema) {
    const errors = {};
    let isValid = true;
    
    for (const [field, rules] of Object.entries(schema)) {
      const value = data[field];
      const fieldErrors = [];
      
      // Check required fields
      if (rules.required && (value === undefined || value === null || value === '')) {
        fieldErrors.push(`${field} is required`);
      }
      
      // Skip other validations if value is not provided and not required
      if ((value === undefined || value === null || value === '') && !rules.required) {
        continue;
      }
      
      // Check type
      if (rules.type && value !== undefined && value !== null) {
        const typeValid = this.validateType(value, rules.type);
        if (!typeValid) {
          fieldErrors.push(`${field} must be a ${rules.type}`);
        }
      }
      
      // Check min length
      if (rules.minLength !== undefined && typeof value === 'string') {
        if (value.length < rules.minLength) {
          fieldErrors.push(`${field} must be at least ${rules.minLength} characters`);
        }
      }
      
      // Check max length
      if (rules.maxLength !== undefined && typeof value === 'string') {
        if (value.length > rules.maxLength) {
          fieldErrors.push(`${field} must be at most ${rules.maxLength} characters`);
        }
      }
      
      // Check min value
      if (rules.min !== undefined && (typeof value === 'number' || !isNaN(Number(value)))) {
        if (Number(value) < rules.min) {
          fieldErrors.push(`${field} must be at least ${rules.min}`);
        }
      }
      
      // Check max value
      if (rules.max !== undefined && (typeof value === 'number' || !isNaN(Number(value)))) {
        if (Number(value) > rules.max) {
          fieldErrors.push(`${field} must be at most ${rules.max}`);
        }
      }
      
      // Check pattern
      if (rules.pattern && typeof value === 'string') {
        const regex = new RegExp(rules.pattern);
        if (!regex.test(value)) {
          fieldErrors.push(`${field} has an invalid format`);
        }
      }
      
      // Check enum values
      if (rules.enum && Array.isArray(rules.enum)) {
        if (!rules.enum.includes(value)) {
          fieldErrors.push(`${field} must be one of: ${rules.enum.join(', ')}`);
        }
      }
      
      // Check custom validation
      if (rules.validate && typeof rules.validate === 'function') {
        const customError = rules.validate(value, data);
        if (customError) {
          fieldErrors.push(customError);
        }
      }
      
      // Add field errors to errors object
      if (fieldErrors.length > 0) {
        errors[field] = fieldErrors;
        isValid = false;
      }
    }
    
    return { isValid, errors };
  }
  
  /**
   * Validate value type
   * @param {any} value - Value to validate
   * @param {string} type - Expected type
   * @returns {boolean} True if value is of expected type
   */
  static validateType(value, type) {
    switch (type) {
      case 'string':
        return typeof value === 'string';
      case 'number':
        return typeof value === 'number' || !isNaN(Number(value));
      case 'boolean':
        return typeof value === 'boolean' || value === 'true' || value === 'false';
      case 'array':
        return Array.isArray(value);
      case 'object':
        return typeof value === 'object' && !Array.isArray(value) && value !== null;
      case 'email':
        return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
      case 'url':
        try {
          new URL(value);
          return true;
        } catch (e) {
          return false;
        }
      default:
        return true;
    }
  }
  
  /**
   * Create a validation schema
   * @param {Object} schema - Schema definition
   * @returns {Object} Validation schema
   */
  static createSchema(schema) {
    return schema;
  }
  
  /**
   * Validate email format
   * @param {string} email - Email to validate
   * @returns {boolean} True if email is valid
   */
  static isValidEmail(email) {
    return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }
  
  /**
   * Validate URL format
   * @param {string} url - URL to validate
   * @returns {boolean} True if URL is valid
   */
  static isValidUrl(url) {
    try {
      new URL(url);
      return true;
    } catch (e) {
      return false;
    }
  }
  
  /**
   * Validate password strength
   * @param {string} password - Password to validate
   * @param {Object} options - Validation options
   * @param {number} [options.minLength=8] - Minimum password length
   * @param {boolean} [options.requireUppercase=true] - Require uppercase letter
   * @param {boolean} [options.requireLowercase=true] - Require lowercase letter
   * @param {boolean} [options.requireNumbers=true] - Require number
   * @param {boolean} [options.requireSpecial=true] - Require special character
   * @returns {Object} Validation result with isValid and errors properties
   */
  static validatePassword(password, options = {}) {
    const {
      minLength = 8,
      requireUppercase = true,
      requireLowercase = true,
      requireNumbers = true,
      requireSpecial = true
    } = options;
    
    const errors = [];
    
    if (!password || typeof password !== 'string') {
      errors.push('Password is required');
      return { isValid: false, errors };
    }
    
    if (password.length < minLength) {
      errors.push(`Password must be at least ${minLength} characters`);
    }
    
    if (requireUppercase && !/[A-Z]/.test(password)) {
      errors.push('Password must contain at least one uppercase letter');
    }
    
    if (requireLowercase && !/[a-z]/.test(password)) {
      errors.push('Password must contain at least one lowercase letter');
    }
    
    if (requireNumbers && !/[0-9]/.test(password)) {
      errors.push('Password must contain at least one number');
    }
    
    if (requireSpecial && !/[^A-Za-z0-9]/.test(password)) {
      errors.push('Password must contain at least one special character');
    }
    
    return {
      isValid: errors.length === 0,
      errors
    };
  }
}

module.exports = Validator;