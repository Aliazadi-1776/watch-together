import 'reflect-metadata';
import { hash } from 'bcryptjs';
import { Database } from './database.js';
import { createUserSchema } from './config.js';

const action=process.argv[2];
const db=new Database();
try {
  if(!['migrate','admin','bootstrap','admin-status'].includes(action)) throw Error('command');
  await db.initialize(action==='migrate' || process.env.WATCH_MIGRATE!=='0');
  if (action==='migrate') {
    console.log('Schema initialized.');
  } else if (action==='admin-status') {
    console.log(await db.hasAdmin()?'present':'empty');
  } else if (action==='bootstrap' && await db.hasAdmin()) {
    console.log('Existing administrator preserved.');
  } else {
    if(process.stdin.isTTY) throw Error('stdin');
    process.stdin.setEncoding('utf8');
    let password='';
    for await(const data of process.stdin) {
      password+=data;
      if(password.length>130) throw Error('size');
    }
    const input=createUserSchema.parse({
      username:process.argv[3],displayName:process.argv[4] || process.argv[3],password:password.replace(/\r?\n$/,'')
    });
    await db.add(input.username,input.displayName,await hash(input.password,12),'admin');
    console.log('Administrator created.');
  }
} catch (error) {
  console.error('Operation failed. Check the database, unique username and password (12 characters to 72 bytes via stdin).');
  process.exitCode=1;
} finally {
  await db.onApplicationShutdown();
}
