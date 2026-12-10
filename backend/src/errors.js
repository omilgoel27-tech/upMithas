"use strict";

// An error caused by invalid client input; its message is safe to show users.
class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status || 400;
  }
}

// Sends a RequestError as JSON, or logs an unexpected error and sends a
// generic message so internal details never reach the client.
function sendError(response, error, logMessage, publicMessage, status) {
  if (error instanceof RequestError) {
    return response.status(error.status).json({ error: error.message });
  }
  console.error(logMessage, error.message);
  return response.status(status || 500).json({ error: publicMessage });
}

module.exports = { RequestError, sendError };
