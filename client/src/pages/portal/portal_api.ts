// **بوابةُ المريض** (قراراتُ المالك ٢٠٢٦-١٢-٠٣) — أنواعُ ما يصل صفحةَ المريض ونداءاتُها.
// النداءاتُ بملفّ الجهاز (`bc_portal`) وحده، ولا تمرّ بجلسة الموظّف: ٤٠١ هنا تعني «ادخل ثانيةً» لا خروجَ موظّف (`AUTH_EXEMPT` في main.tsx).
import type { PatientCard } from "@shared/patient_card";

export interface PortalAppointment {
  id: number; kind: string; title: string; department: string; departmentLabel: string | null;
  branchName: string | null; scheduledAt: string; day: string; weekday: string; dm: string; time: string;
  patientNote: string | null; status: string; statusLabel: string; sessionPay: string | null;
}
export interface PortalPhysioTotals {
  bought: number; gifted: number; paid: number; done: number; paidDone: number; giftDone: number;
  paidRemaining: number; giftRemaining: number; over: number;
}
export interface PortalPhysio {
  byType: (PortalPhysioTotals & { treatmentType: string })[];
  totals: PortalPhysioTotals;
  lines: { paid: string | null; gift: string | null };
}
export interface PortalExercise {
  id: number; name: string; dose: string | null; steps: string[]; stopIf: string | null;
  images: { url: string; caption: string | null }[];
}
export interface PortalMe {
  self: { id: number; name: string };
  family: { id: number; name: string; code: string | null; relation: string | null }[];
  selectedId: number;
  selected: {
    card: PatientCard;
    physio: PortalPhysio | null;
    appointments: { upcoming: PortalAppointment[]; past: PortalAppointment[] };
    exercises: { phaseName: string | null; exercises: PortalExercise[] } | null;
  };
  unread: number;
  push: { subscribed: boolean };
}
export interface PortalInboxItem {
  id: number; patientId: number; patientName: string | null; kind: string; text: string;
  appointmentId: number | null; createdAt: string; read: boolean;
}

export class PortalHttpError extends Error {
  constructor(public status: number, public body: any) { super(String(body?.message ?? status)); }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method, credentials: "include",
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data: any = null;
  try { data = await res.json(); } catch { /* ردٌّ بلا جسم */ }
  if (!res.ok) throw new PortalHttpError(res.status, data);
  return data as T;
}

export const portalApi = {
  me: (patientId?: number | null) => call<PortalMe>("GET", `/api/portal/me${patientId ? `?patientId=${patientId}` : ""}`),
  login: (name: string, phone: string, code: string) => call<{ ok: true; patientId: number }>("POST", "/api/portal/login", { name, phone, code }),
  logout: () => call<{ ok: true }>("POST", "/api/portal/logout", {}),
  inbox: () => call<{ items: PortalInboxItem[]; unread: number }>("GET", "/api/portal/inbox"),
  readAll: () => call<{ ok: true }>("POST", "/api/portal/inbox/read-all", {}),
  readOne: (id: number) => call<{ ok: true }>("POST", `/api/portal/inbox/${id}/read`, {}),
};
