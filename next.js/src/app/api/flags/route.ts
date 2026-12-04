import { NextResponse } from "next/server";
import { z } from "zod";
import { invalidateAlertCache, listFlaggedVehicles } from "@/lib/alerts";
import { authorize } from "@/lib/auth-server";
import { VEHICLE_TYPES } from "@/lib/constants";
import { query } from "@/lib/db";
import { normalizePlate } from "@/lib/detection-query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createFlagSchema = z.object({
  title: z.string().trim().min(2, "Enter a case title or label.").max(120),
  plate: z.string().trim().max(24).optional().default(""),
  vehicleType: z.enum(VEHICLE_TYPES).optional().nullable(),
  color: z.string().trim().max(40).optional().default(""),
  make: z.string().trim().max(60).optional().default(""),
  model: z.string().trim().max(60).optional().default(""),
  severity: z.enum(["high", "medium", "low"]).optional().default("high"),
  note: z.string().trim().max(280).optional().default(""),
});

export async function GET(request: Request) {
  const auth = await authorize(request);
  if ("response" in auth) return auth.response;
  try {
    const flags = await listFlaggedVehicles();
    return NextResponse.json({ flags });
  } catch {
    return NextResponse.json({ error: "Could not load flagged vehicles." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await authorize(request, { admin: true });
  if ("response" in auth) return auth.response;

  const parsed = createFlagSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid flagged vehicle payload." },
      { status: 400 },
    );
  }

  const data = parsed.data;
  const plateNorm = data.plate ? normalizePlate(data.plate) : null;
  if (data.plate && (!plateNorm || plateNorm.length < 2 || plateNorm.length > 15)) {
    return NextResponse.json(
      { error: "Plate must contain between 2 and 15 letters or digits." },
      { status: 400 },
    );
  }
  const vehicleType = data.vehicleType || null;
  const color = data.color ? data.color.toLowerCase() : null;
  const make = data.make || null;
  const model = data.model || null;
  const note = data.note || null;

  if (!plateNorm && !vehicleType && !color && !make && !model) {
    return NextResponse.json(
      { error: "Provide at least a plate number or one huliya attribute (type, color, make, or model)." },
      { status: 400 },
    );
  }

  try {
    const result = await query<{
      id: string;
      title: string;
      plate_norm: string | null;
      vehicle_type: string | null;
      color: string | null;
      make: string | null;
      model: string | null;
      severity: "high" | "medium" | "low";
      note: string | null;
      is_active: boolean;
      created_at: Date;
    }>(
      `INSERT INTO public.flagged_vehicles
         (title, plate_norm, vehicle_type, color, make, model, severity, note, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
       RETURNING id, title, plate_norm, vehicle_type, color, make, model, severity, note, is_active, created_at`,
      [data.title, plateNorm, vehicleType, color, make, model, data.severity, note],
    );
    invalidateAlertCache();
    const row = result.rows[0];
    return NextResponse.json(
      {
        flag: {
          id: row.id,
          title: row.title,
          plateNorm: row.plate_norm,
          vehicleType: row.vehicle_type,
          color: row.color,
          make: row.make,
          model: row.model,
          severity: row.severity,
          note: row.note,
          isActive: row.is_active,
          createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        },
      },
      { status: 201 },
    );
  } catch {
    return NextResponse.json({ error: "Could not save flagged vehicle." }, { status: 503 });
  }
}
