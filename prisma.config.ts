import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: './prisma/schema.prisma',
  datasource: {
    // Not env(): that throws when unset, and `prisma generate` needs no database.
    url: process.env.DATABASE_URL ?? '',
  },
  migrations: {
    path: './prisma/migrations',
  },
});
