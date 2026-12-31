/*
 * The browsers' messages for a module that could not be fetched: Chrome and
 * Edge, Firefox, Safari. The same test as TanStack Router's own.
 */
const MODULE_NOT_FETCHED =
  /^(?:(?:Failed to fetch|error loading) dynamically imported module|Importing a module script failed)/;

/** Whether an error's message says that a module of the app could not be fetched. */
export function isModuleNotFetched(message: string): boolean {
  return MODULE_NOT_FETCHED.test(message);
}
