/**
 * A local stand-in for the parts of Supabase that the H0/H1 runner talks to.
 *
 * FOR TESTING THE RUNNER ONLY. The reviewed SQL and its policies really run, in an
 * in-memory PostgreSQL. The HTTP side is a guess at how Supabase behaves, so nothing
 * here is evidence about Supabase. In particular its signed links never expire, nothing is
 * cached, and deleted files do not come back. It does not look keys up or verify signatures
 * against the other published key: it only picks error messages from the key ID in the token,
 * and treats the "older anon key" as no token. Tests using it check how answers are judged,
 * not how Supabase chooses or verifies keys.
 *
 * `faults` breaks it on purpose, to show that the gates notice.
 */
import { createServer } from "node:http";
import { createPublicKey, randomUUID, verify } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

const PLATFORM = `
  create role anon; create role authenticated; create role service_role bypassrls;
  create role authenticator noinherit login;
  grant anon, authenticated, service_role to authenticator;
  create schema auth;
  create table auth.users (id uuid primary key);
  create schema storage;
  grant usage on schema storage to anon, authenticated, service_role;
  create table storage.buckets (
    id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id), name text,
    version text, metadata jsonb, updated_at timestamptz default clock_timestamp(), unique (bucket_id, name)
  );
  alter table storage.objects enable row level security;
  alter table storage.buckets enable row level security;
  grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create function storage.allow_any_operation(ops text[]) returns boolean language sql stable as $$
    select coalesce(
      regexp_replace(current_setting('storage.operation', true), '^storage\\.', '')
        = any (select regexp_replace(op, '^storage\\.', '') from unnest(ops) as op), false)
  $$;
  create function storage.allow_only_operation(op text) returns boolean language sql stable as $$
    select storage.allow_any_operation(array[op])
  $$;
`;

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

export async function startFakeSupabase({ signingKey, imageResizing = true, faults = {} }) {
  const pg = new PGlite();
  await pg.exec(PLATFORM);
  if (faults.before) await pg.exec(faults.before);

  const files = new Map();
  const links = new Map();
  let revokedKey = false;
  const { kty, crv, x, y } = signingKey;
  const publicKey = createPublicKey({ key: { kty, crv, x, y }, format: "jwk" });

  function roleOf(token) {
    if (!token || token.startsWith("sb_publishable_")) return "anon";
    const [head, body, signature] = token.split(".");
    const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const claims = decode(body);
    if (faults.acceptAnyToken) return claims.role;
    if (faults.acceptForged) return claims.exp > Date.now() / 1000 ? claims.role : null;
    if (revokedKey || decode(head).alg !== "ES256") return null;
    const ok = verify(
      "sha256", Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url")
    );
    return ok && (faults.ignoreExpiry || claims.exp > Date.now() / 1000) ? claims.role : null;
  }

  /** Runs one statement as an API role, as Storage and the Data API do. */
  async function as(role, operation, statement, { keep = true } = {}) {
    const [{ may }] = (await pg.query(
      "select pg_has_role('authenticator', $1, 'SET') as may", [role]
    )).rows;
    if (!may && !faults.stopIgnored) throw Object.assign(new Error("permission denied to set role"), { code: "42501" });
    await pg.exec("begin");
    try {
      await pg.exec(`set local role ${role}; set local storage.operation = ${quote(operation)}`);
      const { rows } = await pg.query(statement);
      await pg.exec(keep ? "commit" : "rollback");
      return rows;
    } catch (error) {
      await pg.exec("rollback");
      throw error;
    }
  }

  const insert = (bucket, name, upsert) =>
    `insert into storage.objects (bucket_id, name, version, metadata)
     values (${quote(bucket)}, ${quote(name)}, ${quote(randomUUID())}, '{"eTag": "x"}')
     ${upsert ? "on conflict (bucket_id, name) do update set version = excluded.version, updated_at = clock_timestamp()" : ""}`;
  const select = (bucket, name) =>
    `select name from storage.objects where bucket_id = ${quote(bucket)} and name = ${quote(name)}`;
  const under = (bucket, prefix) =>
    `select name from storage.objects where bucket_id = ${quote(bucket)} and starts_with(name, ${quote(prefix)})`;

  // Storage sends the real status inside an HTTP 400.
  const storageError = (status, error, message) => ({
    status: 400, json: { statusCode: String(status), error, message },
  });
  const missing = storageError(404, "not_found", "Object not found");
  const noRoute = (method, path) => ({
    status: 404, json: { statusCode: 404, error: "Not Found", message: `Route ${method}:${path} not found` },
  });

  async function storage(role, method, path, body, headers) {
    let m;
    const put = async (bucket, name, operation, upsert, bytes) => {
      await as(role, operation, insert(bucket, name, upsert));
      files.set(`${bucket}/${name}`, bytes);
      return { status: 200, json: { Key: `${bucket}/${name}` } };
    };
    const read = async (bucket, name, operation) =>
      (await as(role, operation, select(bucket, name))).length > 0
        ? { status: 200, bytes: files.get(`${bucket}/${name}`) } : missing;
    const removeNames = async (bucket, names, operation) => {
      const gone = await as(role, operation,
        `delete from storage.objects where bucket_id = ${quote(bucket)} and name in (${names.map(quote).join(",")}) returning name`);
      for (const { name } of gone) files.delete(`${bucket}/${name}`);
      return gone;
    };
    const json = () => JSON.parse(body.toString("utf8") || "{}");

    if (path === "/object/copy" || path === "/object/move") {
      const { bucketId, sourceKey, destinationBucket, destinationKey } = json();
      const operation = `storage.object.${path.slice(8)}`;
      if ((await as(role, operation, select(bucketId, sourceKey))).length === 0) return missing;
      const bytes = files.get(`${bucketId}/${sourceKey}`);
      if (path === "/object/copy") return put(destinationBucket, destinationKey, operation, false, bytes);
      const moved = await as(role, operation,
        `update storage.objects set bucket_id = ${quote(destinationBucket)}, name = ${quote(destinationKey)}
         where bucket_id = ${quote(bucketId)} and name = ${quote(sourceKey)} returning name`);
      if (moved.length === 0) return missing;
      files.delete(`${bucketId}/${sourceKey}`);
      files.set(`${destinationBucket}/${destinationKey}`, bytes);
      return { status: 200, json: { message: "Successfully moved" } };
    }
    if ((m = /^\/object\/list(-v2)?\/([^/]+)$/.exec(path))) {
      const { prefix, search = "" } = json();
      const found = (await as(role, m[1] ? "storage.object.list_v2" : "storage.object.list", under(m[2], prefix)))
        .filter(({ name }) => name.includes(search));
      return { status: 200, json: m[1] ? { objects: found, folders: [] } : found };
    }
    if ((m = /^\/object\/upload\/sign\/([^/]+)\/(.+)$/.exec(path))) {
      await as(role, "storage.object.sign_upload_url", insert(m[1], m[2]), { keep: false });
      return { status: 200, json: { url: "/object/upload/sign/x?token=x" } };
    }
    if ((m = /^\/object\/sign\/([^/]+)$/.exec(path))) {
      const found = [];
      for (const name of json().paths) {
        const ok = (await as(role, "storage.object.sign_many", select(m[1], name))).length > 0;
        found.push({ path: name, signedURL: ok ? "/object/sign/x?token=x" : null });
      }
      return { status: 200, json: found };
    }
    if ((m = /^\/object\/sign\/([^/]+)\/(.+)$/.exec(path))) {
      if (method === "GET") {
        const link = links.get(headers.linkToken);
        return link ? { status: 200, bytes: files.get(link) } : missing;
      }
      if ((await as(role, "storage.object.sign", select(m[1], m[2]))).length === 0) return missing;
      const token = randomUUID();
      links.set(token, `${m[1]}/${m[2]}`);
      return { status: 200, json: { signedURL: `${path}?token=${token}` } };
    }
    if ((m = /^\/object\/info\/([^/]+)\/(.+)$/.exec(path))) return read(m[1], m[2], "object.get_authenticated_info");
    if ((m = /^\/render\/image\/authenticated\/([^/]+)\/(.+)$/.exec(path))) {
      if (!imageResizing) return noRoute(method, path);
      return read(m[1], m[2], "storage.render.image_authenticated");
    }
    if ((m = /^\/(?:object|render\/image)\/public\/([^/]+)\/(.+)$/.exec(path))) {
      if (path.startsWith("/render") && !imageResizing) return noRoute(method, path);
      const [bucket] = (await pg.query(`select public from storage.buckets where id = ${quote(m[1])}`)).rows;
      return bucket?.public ? { status: 200, bytes: files.get(`${m[1]}/${m[2]}`) } : missing;
    }
    // Hosted Storage was seen to send these names on 2026-12-14. It documents the other.
    const downloading = faults.documentedNames ? "storage.object.get_authenticated" : "object.get_authenticated_info";
    if ((m = /^\/object\/authenticated\/([^/]+)\/(.+)$/.exec(path))) return read(m[1], m[2], downloading);
    if (path === "/upload/resumable") {
      const meta = Object.fromEntries(headers["upload-metadata"].split(",").map((part) => {
        const [key, value] = part.split(" ");
        return [key, Buffer.from(value, "base64").toString("utf8")];
      }));
      await as(role, "storage.tus.upload.create", insert(meta.bucketName, meta.objectName), { keep: false });
      return { status: 201 };
    }
    if ((m = /^\/s3\/([^/]+)\/(.+)$/.exec(path))) {
      if (!headers["content-type"]) return { status: 415 };
      return put(m[1], m[2], "storage.s3.object.put", true, body);
    }
    if ((m = /^\/object\/([^/]+)$/.exec(path)) && method === "DELETE") {
      return { status: 200, json: await removeNames(m[1], json().prefixes, "storage.object.delete_many") };
    }
    if ((m = /^\/object\/([^/]+)\/(.+)$/.exec(path))) {
      if (method === "HEAD") return read(m[1], m[2], "object.head_authenticated_info");
      if (method === "GET") return read(m[1], m[2], downloading);
      if (method === "POST") return put(m[1], m[2], "storage.object.upload", headers["x-upsert"] === "true", body);
      if (method === "DELETE") {
        return (await removeNames(m[1], [m[2]], "storage.object.delete")).length > 0 ? { status: 200, json: {} } : missing;
      }
      const updated = await as(role, "storage.object.upload_update",
        `update storage.objects set version = ${quote(randomUUID())}, updated_at = clock_timestamp()
         where bucket_id = ${quote(m[1])} and name = ${quote(m[2])} returning name`);
      if (updated.length === 0) return missing;
      files.set(`${m[1]}/${m[2]}`, body);
      return { status: 200, json: {} };
    }
    if ((m = /^\/bucket(?:\/([^/]+))?(\/empty)?$/.exec(path))) {
      if (m[2] && role !== "service_role") {
        return { status: 403, json: { statusCode: "403", code: "AccessDenied", error: "Unauthorized", message: "Access denied: Invalid role" } };
      }
      if (method === "DELETE") {
        // Checked before permission, as Supabase does.
        const { rows } = await pg.query(`select 1 from storage.objects where bucket_id = ${quote(m[1])} limit 1`);
        if (rows.length > 0) {
          return { status: 400, json: { statusCode: "409", code: "ResourceNotEmpty", error: "InvalidRequest", message: "not empty" } };
        }
      }
      const where = `where id = ${quote(m[1])} returning id`;
      const statement = {
        GET: "select id from storage.buckets",
        POST: m[2] ? `select id from storage.buckets where id = ${quote(m[1])}`
          : `insert into storage.buckets (id, public) values (${quote(json().id)}, true) returning id`,
        PUT: `update storage.buckets set public = ${json().public === true} ${where}`,
        DELETE: `delete from storage.buckets ${where}`,
      }[method];
      const found = await as(role, `storage.bucket.${method}`, statement);
      if (method === "GET") return { status: 200, json: found };
      return found.length > 0 ? { status: 200, json: {} } : missing;
    }
    return noRoute(method, path);
  }

  async function data(role, method, path, body, headers) {
    const schema = headers["accept-profile"] ?? "public";
    if (schema !== "public") return { status: 406, json: { code: "PGRST106" } };
    if (path === "/rpc/h0_commit") {
      const [{ answer }] = await as(role, "", `select public.h0_commit(${quote(JSON.parse(body).p_id)}) as answer`);
      return { status: 200, json: answer };
    }
    if (path === "/h0_canary") return { status: 200, json: await as(role, "", "select note from public.h0_canary") };
    return { status: 404, json: { code: "PGRST205" } };
  }

  // One request at a time: there is one database connection.
  let queue = Promise.resolve();
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      queue = queue.then(async () => {
        const url = new URL(request.url, "http://localhost");
        const headers = { ...request.headers, linkToken: url.searchParams.get("token") };
        let answer;
        try {
          const token = headers["x-amz-security-token"] ?? headers.authorization?.replace(/^Bearer /, "");
          const role = roleOf(token);
          const body = Buffer.concat(chunks);
          const path = decodeURIComponent(url.pathname);
          if (path === "/auth/v1/.well-known/jwks.json") {
            // The project's own other key, and ours until it is revoked.
            const keys = [{ kid: "other", kty, crv }, ...(revokedKey ? [] : [{ kid: signingKey.kid, kty, crv, x, y }])];
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ keys }));
            return;
          }
          const fault = await faults.http?.(path, request.method, role, pg);
          const inStorage = path.startsWith("/storage/v1");
          if (fault) answer = fault;
          else if (role === null) {
            // A key is looked up by its ID. The project's other key is "other".
            let kid;
            try {
              kid = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")).kid;
            } catch {
              // Not a token at all.
            }
            const known = kid === undefined || kid === "other" || (kid === signingKey.kid && !revokedKey);
            answer = inStorage ? storageError(403, "Unauthorized", known ? "signature verification failed"
              : "Key for the ES256 algorithm must be one of type CryptoKey, KeyObject, or JSON Web Key. Received an instance of Uint8Array")
              : { status: 401, json: { code: "PGRST301", message: "No suitable key or wrong key type" } };
          }
          else if (path.startsWith("/storage/v1")) answer = await storage(role, request.method, path.slice(11), body, headers);
          else if (path.startsWith("/rest/v1")) answer = await data(role, request.method, path.slice(8), body, headers);
          else if (path === "/graphql/v1") {
            const [{ sees }] = (await pg.query(
              "select coalesce(has_table_privilege($1, to_regclass('public.h0_canary'), 'select'), false) as sees", [role]
            )).rows;
            const fields = sees || faults.graphqlShowsAll ? [{ name: "h0_canaryCollection" }] : [];
            answer = faults.graphqlOff ? { status: 404, json: {} }
              : { status: 200, json: { data: { __schema: { queryType: { fields } } } } };
          }
          else answer = { status: 403, json: { error: "not allowed" } };
        } catch (error) {
          const inData = request.url.startsWith("/rest/");
          if (error.code === "42501") {
            answer = inData ? { status: 403, json: { code: "42501", message: "permission denied" } }
              : storageError(403, "Unauthorized", "new row violates row-level security policy");
          } else if (error.code === "23505") {
            answer = storageError(409, "Duplicate", "The resource already exists");
          } else answer = { status: 500, json: { code: error.code ?? "fault" } };
        }
        response.writeHead(answer.status, { "content-type": answer.bytes ? "image/png" : "application/json" });
        response.end(request.method === "HEAD" ? undefined : answer.bytes ?? JSON.stringify(answer.json ?? {}));
      });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  let dead = false;
  const alive = () => {
    if (dead) throw Object.assign(new Error("connection lost"), { code: "08006" });
  };
  const query = async (text, parameters) => (await pg.query(text, parameters)).rows;
  const exec = async (text) => {
    try {
      await pg.exec(text);
    } catch (error) {
      await pg.exec("rollback");
      throw error;
    }
  };

  return {
    /** A second connection, which survives loseConnection(). */
    reconnect: async () => ({ query, exec }),
    loseConnection: () => {
      dead = true;
    },
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    db: {
      query: async (text, parameters) => {
        alive();
        return query(text, parameters);
      },
      exec: async (text) => {
        alive();
        return exec(text);
      },
    },
    revokeKey: () => {
      revokedKey = true;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await pg.close();
    },
  };
}
