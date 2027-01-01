/**
 * Demo outbound guard.
 *
 * A demo visitor's request runs inside a demo context (set from
 * req.session.isDemo by demoContextMiddleware). Every outbound integration
 * checks the context at the point it would reach the outside world:
 *
 *   - email:     getTransporter() hands back a JSON transport that delivers nothing
 *   - SMS:       sendViaTwilio() records nothing and returns without sending
 *   - Documenso: requests throw DemoOutboundBlockedError
 *   - PayPal / Stripe: requests throw DemoOutboundBlockedError
 *
 * This is the integration-layer check the SaaS-readiness gap analysis asked
 * for, so the guarantee does not depend on every route remembering
 * blockDemoWrites.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, Response } from "express";

interface DemoContext { demo: boolean }

const storage = new AsyncLocalStorage<DemoContext>();

export class DemoOutboundBlockedError extends Error {
  readonly code = "DEMO_OUTBOUND_BLOCKED";
  constructor(readonly channel: string) {
    super(`${channel} is turned off in the demo. Start a free trial to use it for real.`);
    this.name = "DemoOutboundBlockedError";
  }
}

export function runWithDemoContext<T>(demo: boolean, fn: () => T): T {
  return storage.run({ demo }, fn);
}

/** True while handling a request from a demo session. */
export function isDemoContext(): boolean {
  return storage.getStore()?.demo === true;
}

/** Throws when called from a demo session. */
export function assertNotDemo(channel: string): void {
  if (isDemoContext()) throw new DemoOutboundBlockedError(channel);
}

/** Mount after the session middleware. */
export function demoContextMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const demo = (req as Request & { session?: { isDemo?: boolean } }).session?.isDemo === true;
  storage.run({ demo }, () => next());
}
