// An error carrying the Alexa.ErrorResponse type to answer with. message is our reading of what went wrong;
// raw, when there is one, is what HAP-NodeJS or the network actually said, logged ahead of it.
class CameraError extends Error {
  constructor(type, message, raw) {
    super(message);
    this.name = 'CameraError';
    this.type = type;
    this.raw = raw;
  }
}

module.exports = { CameraError };
