// A receptionist is a scheduler, not a provider or owner.
// Explicit default-deny: any new authenticated API is unavailable until reviewed.
const receptionistRoutes: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^\/api\/appointments$/, ["GET","POST"]],
  [/^\/api\/appointments\/\d+$/, ["PUT","PATCH"]],
  [/^\/api\/appointments\/\d+\/booking-answers$/, ["GET"]],
  [/^\/api\/customers$/, ["GET","POST"]],
  [/^\/api\/customers\/\d+$/, ["PUT","PATCH"]],
  [/^\/api\/services$/, ["GET"]],
  [/^\/api\/staff$/, ["GET"]],
  [/^\/api\/staff-services$/, ["GET"]],
  [/^\/api\/staff-availability$/, ["GET"]],
  [/^\/api\/staff-time-off$/, ["GET"]],
  [/^\/api\/slots$/, ["GET"]],
  [/^\/api\/profile$/, ["GET","PUT","PATCH"]],
];

export function receptionistMayAccess(method: string, pathname: string) {
  const path = pathname.replace(/\/$/,"");
  return receptionistRoutes.some(([pattern,methods])=>pattern.test(path)&&methods.includes(method.toUpperCase()));
}

export function canScheduleTeam(role: string) {
  return role === "OWNER" || role === "RECEPTIONIST";
}
