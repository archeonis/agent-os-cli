import {open} from 'node:fs/promises';
// APFS may reject directory fsync with EINVAL. Preserve atomic rename and
// file fsync, but fail closed on every other error (including Linux).
export async function syncDirectory(path){
  const d=await open(path,'r');
  try{await d.sync();}catch(e){if(process.platform!=='darwin'||!['EINVAL','ENOTSUP'].includes(e.code))throw e;}finally{await d.close();}
}
