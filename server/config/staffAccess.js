// Staff accounts and their data are preserved. Re-enabling requires a reviewed release.
// Keep this independent of environment variables, user input and database flags.
export function staffAccessEnabled() {
  return false;
}
