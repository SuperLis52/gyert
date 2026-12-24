import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";

export function databaseOptions(connectionString, read = readFileSync) {
  if (!connectionString?.match(/^postgres(ql)?:\/\//))
    throw Error("Missing PostgreSQL URL");
  const url = new URL(connectionString);
  if (!url.hostname.endsWith(".aivencloud.com")) return { connectionString };
  // pg connection URL options can override the explicit TLS configuration.
  const ca = read("/etc/secrets/ca.pem", "utf8");
  new X509Certificate(ca);
  url.search = "";
  return {
    connectionString: url.href,
    ssl: { ca, rejectUnauthorized: true, servername: url.hostname },
  };
}

// Never migrate the legacy Python service's DATABASE_URL.
export function serviceDatabase(env) {
  const dedicated = env.GYERT_DATABASE_URL;
  if (
    env.RENDER_EXTERNAL_HOSTNAME === "gyert.onrender.com" ||
    env.APP_ORIGIN === "https://gyert.onrender.com"
  ) {
    if (!dedicated) throw Error("Missing isolated Gyert database");
  }
  return databaseOptions(
    dedicated ?? env.DATABASE_URL,
    env.GYERT_CA_PEM ? () => env.GYERT_CA_PEM : readFileSync,
  );
}
