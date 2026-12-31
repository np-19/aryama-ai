import { z } from 'zod';

export const shortStr = z.string().trim().min(1).max(200);
export const longStr = z.string().trim().min(1).max(2400);
export const pairList = z.array(z.tuple([shortStr, longStr])).min(1).max(30);
