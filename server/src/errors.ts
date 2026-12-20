export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: any) { super(message); }
}
export const forbidden = (m = "You do not have permission to do this.") => new HttpError(403, m, "SEC-001");
export const notFound = (m = "Not found") => new HttpError(404, m, "NOT_FOUND");
export const bad = (m: string, details?: any) => new HttpError(400, m, "VALIDATION", details);
export const conflict = (m: string, details?: any) => new HttpError(409, m, "CONFLICT", details);
