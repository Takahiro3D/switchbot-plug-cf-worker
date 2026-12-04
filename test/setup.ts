import { env } from "cloudflare:test";

interface D1Migration {
  name: string;
  queries: string[];
}

const migrations = (env as unknown as { TEST_MIGRATIONS?: D1Migration[] }).TEST_MIGRATIONS ?? [];

for (const migration of migrations) {
  for (const query of migration.queries) {
    await env.DB.prepare(query).run();
  }
}
