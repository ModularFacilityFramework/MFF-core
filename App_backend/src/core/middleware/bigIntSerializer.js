/**
 * Middleware to handle BigInt serialization globally
 * Adds a custom JSON serializer to the response object that converts BigInt to strings
 * 
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next function
 */
const bigIntSerializer = (req, res, next) => {
    const originalJson = res.json;
    res.json = function(body) {
        try {
            // Custom replacer function to handle BigInt values
            const replacer = (key, value) => {
                if (typeof value === 'bigint') {
                    return value.toString();
                }
                return value;
            };

            // First stringify with our custom replacer
            const jsonString = JSON.stringify(body, replacer);

            // Then parse and send
            return originalJson.call(this, JSON.parse(jsonString));
        } catch (err) {
            console.error('Error serializing response:', err);

            // If the error is about BigInt serialization, try a more direct approach
            if (err.message && err.message.includes('BigInt')) {
                try {
                    // Convert all BigInt values in the object recursively
                    const convertBigInts = (obj) => {
                        if (obj === null || obj === undefined) return obj;

                        if (typeof obj === 'bigint') {
                            return obj.toString();
                        }

                        if (Array.isArray(obj)) {
                            return obj.map(item => convertBigInts(item));
                        }

                        if (typeof obj === 'object') {
                            const newObj = {};
                            for (const key in obj) {
                                newObj[key] = convertBigInts(obj[key]);
                            }
                            return newObj;
                        }

                        return obj;
                    };

                    const convertedBody = convertBigInts(body);
                    return originalJson.call(this, convertedBody);
                } catch (deepErr) {
                    console.error('Error in deep BigInt conversion:', deepErr);
                }
            }

            // Last resort: fall back to original method
            return originalJson.call(this, body);
        }
    };
    next();
};

module.exports = bigIntSerializer;