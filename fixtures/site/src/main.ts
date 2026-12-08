/** Runs the fixture site for manual recording: npm start -w @webcrawler/fixture-site */
import { startFixtureSite } from "./server.js";

const port = Number(process.env.PORT ?? 4173);
const site = await startFixtureSite({ port });
console.log(`Fixture site running at ${site.url}/markets (Ctrl+C to stop)`);
