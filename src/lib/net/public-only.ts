import "server-only";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { Agent } from "undici";
import { privateAddress } from "@/lib/integrations/databases";

/**
 * A connection pool for undici's fetch that only connects to public internet addresses. The check
 * runs on every connection, after DNS, so a name can't pass a check and then point at Baba's own
 * network (a private IP, the cloud metadata address) when the request is really made.
 */
export function publicOnlyAgent(opts: { connectMs?: number; requestMs?: number } = {}) {
  return new Agent({
    connect: {
      timeout: opts.connectMs ?? 10_000,
      lookup(hostname, options, callback) {
        dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
          if (error) return callback(error, "", 4);
          const list = Array.isArray(addresses) ? addresses : [];
          if (list.length === 0) return callback(new Error(`Couldn't find ${hostname}.`), "", 4);
          if (list.some((a) => privateAddress(a.address))) return callback(new Error("That address points to a private network."), "", 4);
          if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
          callback(null, list[0].address, list[0].family);
        });
      },
    },
    headersTimeout: opts.requestMs ?? 30_000,
    bodyTimeout: opts.requestMs ?? 30_000,
  });
}
