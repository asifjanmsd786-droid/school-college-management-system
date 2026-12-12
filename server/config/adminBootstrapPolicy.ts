export function isAdminBootstrapEnabled(
  environment: Readonly<Record<string, string | undefined>>,
  isProduction: boolean,
): boolean {
  return isProduction && environment.ADMIN_BOOTSTRAP_ON_START === 'true';
}
