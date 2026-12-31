/** Some websites refuse only hidden browsers: such a visit is made once more in a visible window. */
export async function inWindowIfRefused<T extends { status: string }>(
  visit: (headless: boolean) => Promise<T>,
  /** True hides the second visit too. For tests. */
  keepHidden = false,
): Promise<T & { openedWindow?: true }> {
  const hidden = await visit(true);
  if (hidden.status !== "refused-by-website") return hidden;
  return { ...(await visit(keepHidden)), openedWindow: true };
}
