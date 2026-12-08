export class Fault extends Error {
  // context locates the object and field for the client: {object_type, object_id, object_label, field, component, value}.
  constructor(code, status = 422, detail = "", context = undefined) {
    super(detail || code);
    this.code = code;
    this.status = status;
    if (context) this.context = context;
  }
}
