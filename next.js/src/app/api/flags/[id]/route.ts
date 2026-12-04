import { NextResponse } from "next/server";
import { z } from "zod";
import { invalidateAlertCache } from "@/lib/alerts";
import { authorize } from "@/lib/auth-server";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();
const patchSchema = z.object({
  isActive: z.boolean().optional(),
  note: z.string().trim().max(280).nullable().optional(),
  severity: z.enum(["high", "medium", "low"]).optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authorize(request, { admin: true });
  if ("response" in auth) return auth.response;

  const { id } = await context.params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: "Invalid flag ID." }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid update payload." }, { status: 400 });
  }
  const { isActive, note, severity } = parsed.data;
  const result = await query(
    `UPDATE public.flagged_vehicles
     SET is_active = COALESCE($2, is_active),
         note = CASE WHEN $3::boolean THEN $4 ELSE note END,
         severity = COALESCE($5, severity)
     WHERE id = $1
     RETURNING id`,
    [id, isActive ?? null, note !== undefined, note ?? null, severity ?? null],
  );
  if (result.rowCount !== 1) {
    return NextResponse.json({ error: "Flag not found." }, { status: 404 });
  }
  invalidateAlertCache();
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authorize(request, { admin: true });
  if ("response" in auth) return auth.response;

  const { id } = await context.params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: "Invalid flag ID." }, { status: 400 });
  }
  const result = await query("DELETE FROM public.flagged_vehicles WHERE id = $1 RETURNING id", [id]);
  if (result.rowCount !== 1) {
    return NextResponse.json({ error: "Flag not found." }, { status: 404 });
  }
  invalidateAlertCache();
  return NextResponse.json({ ok: true });
}
