import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { App } from 'aws-cdk-lib';
import { WishTreeStack } from '../lib/wish-tree-stack';
import { readConfig, stackName } from '../lib/config';

// Load the repo-root .env (never committed).
config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env') });

const { account, region, ...props } = readConfig(process.env);
const app = new App();
new WishTreeStack(app, stackName(props.stage), { env: { account, region }, ...props });
