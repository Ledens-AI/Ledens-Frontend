// Error con código HTTP que las rutas de /api/inmuebles convierten en una respuesta JSON.
export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
