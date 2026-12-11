/** Baba's booking tools (src/lib/bookings/bookings.ts runs them). Pure, so the wiring can be checked in tests. */

export const BOOKING_TOOL_NAMES = new Set(["bookings_setup", "bookings_list", "bookings_free_times", "bookings_cancel"]);

/** Changes customers see or feel: each waits for a person's OK, showing exactly what will happen. */
export const BOOKING_NEEDS_APPROVAL = new Set(["bookings_setup", "bookings_cancel"]);

export const BOOKING_LABELS: Record<string, string> = {
  bookings_setup: "Setting up online booking",
  bookings_list: "Checking bookings",
  bookings_free_times: "Checking free times",
  bookings_cancel: "Cancelling a booking",
};
