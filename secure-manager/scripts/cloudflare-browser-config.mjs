// The browser publishable key already exists in the app's old public configuration.
// No account secret, service role, token or private data may enter the build.
export function parseBrowserConfig(source){
 if(typeof source!=='string')throw Error('Missing browser configuration');
 const origins=[...source.matchAll(/SUPABASE_URL\s*=\s*['"](https:\/\/[a-z0-9]+\.supabase\.co)['"]/g)];
 const keys=[...source.matchAll(/SUPABASE_PUBLISHABLE_KEY\s*=\s*['"](sb_publishable_[A-Za-z0-9_-]{20,100})['"]/g)];
 if(origins.length!==1||keys.length!==1)throw Error('Existing public browser configuration missing or invalid');
 return {origin:origins[0][1],key:keys[0][1]};
}
