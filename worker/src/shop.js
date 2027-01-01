// The market was removed. This empty class stays, because the deployed worker
// already has it: deleting it would need a migration that erases its storage.
import { DurableObject } from "cloudflare:workers";

export class Shop extends DurableObject {}
