/** Some websites refuse only hidden browsers: such a visit is made once more in a visible window. */

/** The website did not serve an address the Workflow opens. */
export interface RefusedByWebsite {
  status: "refused-by-website";
  error: string;
}

/** Typed by that status, so that renaming it does not compile until the second visit looks for the new name. */
const REFUSED: RefusedByWebsite["status"] = "refused-by-website";

export async function inWindowIfRefused<T extends { status: string }>(
  visit: (headless: boolean) => Promise<T | RefusedByWebsite>,
  /** True hides the second visit too. For tests. */
  keepHidden = false,
): Promise<(T | RefusedByWebsite) & { openedWindow?: true }> {
  const hidden = await visit(true);
  if (hidden.status !== REFUSED) return hidden;
  return { ...(await visit(keepHidden)), openedWindow: true };
}
