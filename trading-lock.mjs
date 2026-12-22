const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  }
});

export class TradingLock {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    if (request.method !== "POST") {
      return json({ ok: false, error: "Yalnızca POST kabul edilir." }, 405);
    }

    const secret = this.env.REAL_TRADING_LOCK_TOKEN;
    if (!secret) {
      return json({ ok: false, error: "Kilit güvenlik anahtarı tanımlanmamış." }, 503);
    }

    if (request.headers.get("Authorization") !== "Bearer " + secret) {
      return json({ ok: false, error: "Yetkisiz istek." }, 401);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "Geçersiz JSON." }, 400);
    }

    if (body.op === "acquire") {
      const signalId = String(body.signalId || "");
      if (!signalId || signalId.length > 160) {
        return json({ ok: false, error: "INVALID_SIGNAL_ID" }, 400);
      }

      const token = crypto.randomUUID();
      const result = await this.ctx.storage.transaction(async tx => {
        const completed = await tx.get("completed_signal:" + signalId);
        if (completed) return { ok: false, error: "DUPLICATE_SIGNAL" };

        const current = await tx.get("active_lock");
        if (current) return { ok: false, error: "TRADING_LOCKED" };

        await tx.put("active_lock", {
          token,
          signalId,
          acquiredAt: new Date().toISOString()
        });

        return { ok: true, token };
      });

      return json(result, result.ok ? 200 : 409);
    }

    if (body.op === "markUncertain") {
      if (typeof body.token !== "string" || !body.token) {
        return json({ ok: false, error: "LOCK_TOKEN_REQUIRED" }, 400);
      }

      const allowedReasons = [
        "ENTRY_RESULT_UNKNOWN",
        "EMERGENCY_CLOSE_FAILED",
        "LOCK_FINALIZATION_FAILED"
      ];

      if (!allowedReasons.includes(body.reason)) {
        return json({ ok: false, error: "INVALID_UNCERTAIN_REASON" }, 400);
      }

      const result = await this.ctx.storage.transaction(async tx => {
        const current = await tx.get("active_lock");
        if (!current || current.token !== body.token) {
          return { ok: false, error: "LOCK_TOKEN_MISMATCH" };
        }

        const updated = {
          ...current,
          state: "RECONCILIATION_REQUIRED",
          reason: body.reason,
          updatedAt: new Date().toISOString()
        };

        await tx.put("active_lock", updated);
        return { ok: true, state: updated.state };
      });

      return json(result, result.ok ? 200 : 409);
    }

    if (body.op === "complete") {
      if (typeof body.token !== "string" || !body.token) {
        return json({ ok: false, error: "LOCK_TOKEN_REQUIRED" }, 400);
      }

      const result = await this.ctx.storage.transaction(async tx => {
        const current = await tx.get("active_lock");
        if (!current || current.token !== body.token) {
          return { ok: false, error: "LOCK_TOKEN_MISMATCH" };
        }
        if (current.state === "RECONCILIATION_REQUIRED") {
          return { ok: false, error: "RECONCILIATION_REQUIRED" };
        }

        await tx.put("completed_signal:" + current.signalId, {
          signalId: current.signalId,
          completedAt: new Date().toISOString()
        });

        return { ok: true, completed: true };
      });

      return json(result, result.ok ? 200 : 409);
    }

    if (body.op === "release") {
      if (typeof body.token !== "string" || !body.token) {
        return json({ ok: false, error: "Kilit tokenı gerekli." }, 400);
      }

      const result = await this.ctx.storage.transaction(async tx => {
        const current = await tx.get("active_lock");
        if (!current || current.token !== body.token) {
          return { ok: false, error: "LOCK_TOKEN_MISMATCH" };
        }
        if (current.state === "RECONCILIATION_REQUIRED") {
          return { ok: false, error: "RECONCILIATION_REQUIRED" };
        }

        await tx.delete("active_lock");
        return { ok: true, released: true };
      });

      return json(result, result.ok ? 200 : 409);
    }

    if (body.op === "status") {
      const current = await this.ctx.storage.get("active_lock");
      const lock = current
        ? {
            signalId: current.signalId,
            acquiredAt: current.acquiredAt,
            state: current.state || "ACTIVE",
            reason: current.reason || null,
            updatedAt: current.updatedAt || null
          }
        : null;

      return json({ ok: true, locked: Boolean(current), lock });
    }

    return json({ ok: false, error: "Geçersiz kilit işlemi." }, 400);
  }
}
