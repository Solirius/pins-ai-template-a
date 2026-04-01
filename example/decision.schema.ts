import { z } from 'zod';

export const decisionSchema = z.object({
	caseReference: z.string().min(1).describe('Case reference (number only)'),
	decision: z.enum(['dismissed', 'upheld']).describe('Whether the decision is dismissed or upheld.'),
	reason: z.string().min(1).describe('Principal reason in no more than a few sentences.'),
});

export default decisionSchema;
