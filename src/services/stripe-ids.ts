/** The id of an expandable Stripe reference, whether expanded or not. */
export function stripeIdOf(
  ref: string | { id: string } | null | undefined,
): string | undefined {
  return typeof ref === "string" ? ref : ref?.id;
}
