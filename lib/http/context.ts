import { getDb } from '@/lib/db/client';
import type { Ctx } from '@/lib/domain/context';
import { parseOffsets, parsePreviewSeconds } from '@/lib/domain/lifecycle';

export const getCtx = async (): Promise<Ctx> => ({ db: await getDb(), now: () => new Date(), offsets: parseOffsets(process.env.ORDER_STAGE_SECONDS), previewSeconds: parsePreviewSeconds(process.env.PREVIEW_SECONDS) });
