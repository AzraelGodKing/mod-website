// Deploy entry for poi.azraelsmods.com. The public site is the default export from index.ts;
// PoiAdmin is a named entrypoint that only Workers with a service binding can call (the
// /admin page on azraelsmods.com). It has no public URL. index.ts stays free of
// cloudflare:workers so the tests can import it under plain Node.
import { WorkerEntrypoint } from "cloudflare:workers";
import site, { adminIngestStatus, type Env } from "./index";

export class PoiAdmin extends WorkerEntrypoint<Env> {
  // Whether the ingest token is set, and when the game server last reported. No secrets.
  async status() {
    return adminIngestStatus(this.env);
  }

  // The exact POI_INGEST_TOKEN that /api/poi/ingest compares against.
  async ingestToken(): Promise<string | null> {
    return this.env.POI_INGEST_TOKEN || null;
  }
}

export default site;
