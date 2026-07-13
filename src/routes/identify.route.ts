/**
 * src/routes/identify.route.ts
 *
 * Route definitions for the /identify and /health endpoints.
 *
 * Keeping routes in a dedicated module (instead of inline in app.ts) makes
 * it easy to version the API later (e.g. mount at /v1/identify) and keeps
 * app.ts as a clean composition root.
 */

import { Router } from 'express';
import { identifyHandler } from '../controllers/identify.controller';

const router = Router();

/**
 * POST /identify
 *
 * Accepts { email?, phoneNumber? } and returns the reconciled identity group.
 * At least one field must be present; Zod validation in the controller enforces this.
 */
router.post('/identify', identifyHandler);

/**
 * GET /health
 *
 * Lightweight liveness probe used by Docker HEALTHCHECK and load-balancer
 * health checks.  Returns 200 + a JSON body so monitoring tools can parse it.
 */
router.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
});

export default router;
