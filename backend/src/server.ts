import 'dotenv/config';
import { createApp } from './app';
import { authSafetyWarnings, loadEnv, printAuthSafetyWarnings } from './config/env';
import { prisma } from './config/prisma';
import { verifyDatabaseSchema } from './config/startupCheck';
import { HttpLdapAuthClient, MockLdapAuthClient } from './auth/ldapClient';
import { startSlaSyncJob } from './jobs/slaSyncJob';

const env = loadEnv();

const ldap =
  env.authMode === 'ldap'
    ? new HttpLdapAuthClient(env.ldapApiUrl)
    : new MockLdapAuthClient();

const app = createApp({ prisma, env, ldap });

async function start() {
  try {
    await verifyDatabaseSchema(prisma);
  } catch {
    process.exit(1);
  }

  app.listen(env.port, () => {
    console.log(`[server] SSD Tracker backend listening on http://localhost:${env.port}/api`);
    console.log(`[server] NODE_ENV=${env.nodeEnv} AUTH_MODE=${env.authMode} AUTH_OPTIONAL=${env.authOptional}`);

    // Single in-process daily SLA persistence job — see jobs/slaSyncJob.ts and
    // README §2.1. Must run in exactly one process (PM2: no cluster mode).
    startSlaSyncJob(prisma);

    // One banner for both insecure-by-default auth settings — including the case
    // where the variable is simply ABSENT and falls into the dangerous default.
    printAuthSafetyWarnings(authSafetyWarnings());

    // Absent SSD_KEY_USER_EMAIL is the SAFE default (nobody can demote/delete an
    // SSD from the app, same as before this feature existed) — a plain warning
    // rather than the insecure-auth banner above.
    if (!env.ssdKeyUserEmail) {
      console.warn(
        '[server] SSD_KEY_USER_EMAIL is not set — no SSD user can be demoted or deleted from the app '
        + '(an SSD can still be granted/promoted by any SSD). Set it to designate the Key User.',
      );
    }
  });
}

start();
