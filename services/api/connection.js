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
