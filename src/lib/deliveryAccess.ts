export function canReadDeliveryReport(session: unknown): boolean {
  if (!session || typeof session !== "object") return false;
  return "role" in session && session.role === "super" &&
    "test" in session && session.test === false;
}
