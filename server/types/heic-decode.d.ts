// `heic-decode` بلا أنواع منشورة — ما نستعمله منه وحده (`server/physio_exam_attachments/normalize.ts`).
declare module "heic-decode" {
  function decode(input: { buffer: ArrayBufferLike | Uint8Array }): Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
  export default decode;
}
