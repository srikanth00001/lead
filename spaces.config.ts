import { S3Client } from '@aws-sdk/client-s3';
import * as dotenv from 'dotenv';

dotenv.config();

export const spaces = new S3Client({
  region: process.env.DO_SPACE_REGION,
  endpoint: process.env.DO_SPACE_ENDPOINT ?? 'https://blr1.digitaloceanspaces.com', 
  credentials: {
    accessKeyId: process.env.DO_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.DO_SECRET_ACCESS_KEY || '',
  },
});
