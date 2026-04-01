import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { DefaultAzureCredential, getBearerTokenProvider } from '@azure/identity';
import { DocxLoader } from '@langchain/community/document_loaders/fs/docx';
import { PDFLoader } from '@langchain/community/document_loaders/fs/pdf';
import { AzureChatOpenAI } from '@langchain/openai';
import { createAgent } from 'langchain';
import type { z } from 'zod';

function fail(message: string): never {
	throw new Error(message);
}

function required<ValueType>(value: ValueType | undefined, message: string): ValueType {
	return value ?? fail(message);
}

type Options = {
	deployment: string;
	prompt: string;
	schema: string;
	files: [string, ...string[]];
};

function parseOptions(args: string[]): Options {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			deployment: { type: 'string' },
			prompt: { type: 'string' },
			schema: { type: 'string' },
		},
	});

	return {
		deployment: required(values.deployment, 'The --deployment argument is required.'),
		prompt: required(values.prompt, 'The --prompt argument is required.'),
		schema: required(values.schema, 'The --schema argument is required.'),
		files:
			positionals.length > 0
				? (positionals as [string, ...string[]])
				: fail('Provide at least one document file path.'),
	};
}

function createModel(azureOpenAIApiKey: string | undefined, deploymentName: string): AzureChatOpenAI {
	const azureADTokenProvider = azureOpenAIApiKey
		? undefined
		: getBearerTokenProvider(new DefaultAzureCredential(), 'https://cognitiveservices.azure.com/.default');

	return new AzureChatOpenAI({
		azureOpenAIApiKey,
		azureADTokenProvider,
		azureOpenAIApiDeploymentName: deploymentName,
	});
}

async function loadSchema(schema: string): Promise<z.ZodObject<z.ZodRawShape>> {
	const parts = schema.split('#');
	if (parts.length > 2) {
		throw new Error('The --schema argument must be formatted as <path>#<exportName> or <path>.');
	}

	const path = parts[0];
	const name = parts[1] ?? 'default';
	if (!path || !name) {
		throw new Error('The --schema argument must be formatted as <path>#<exportName> or <path>.');
	}

	const exports = (await import(pathToFileURL(path).href)) as {
		default?: z.ZodObject<z.ZodRawShape>;
		[name: string]: z.ZodObject<z.ZodRawShape> | undefined;
	};
	if (!exports[name]) {
		throw new Error(`Schema module must export ${name} as a Zod schema.`);
	}
	return exports[name];
}

async function loadDocument(path: string): Promise<string> {
	const loaders = {
		'.doc': DocxLoader,
		'.docx': DocxLoader,
		'.pdf': PDFLoader,
	};
	const loader = loaders[extname(path).toLowerCase() as keyof typeof loaders];
	if (!loader) {
		return readFile(path, 'utf8');
	}

	const documents = await new loader(path).load();
	return documents.map((document) => document.pageContent).join('\n\n');
}

async function run(): Promise<void> {
	const options = parseOptions(process.argv.slice(2));
	const model = createModel(process.env.AZURE_OPENAI_API_KEY, options.deployment);
	const systemPrompt = await readFile(options.prompt, 'utf8');
	const responseFormat = await loadSchema(options.schema);
	const agent = createAgent({ model, systemPrompt, responseFormat });

	for (const path of options.files) {
		const content = await loadDocument(path);
		const response = await agent.invoke({
			messages: [
				{
					role: 'user',
					content,
				},
			],
		});
		const results = responseFormat.parse(response.structuredResponse);
		process.stdout.write(`${JSON.stringify({ path, ...results })}\n`);
	}
}

run().catch((error: unknown) => {
	console.error(error);
	process.exitCode = 1;
});
