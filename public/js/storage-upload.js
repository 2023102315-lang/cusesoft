export async function uploadPrivateFile(file, authorizePath, completePath, request) {
  const authorization = await request(authorizePath, { method: 'POST', body: { fileName: file.name, size: file.size } });
  const uploadUrl = new URL(authorization.uploadUrl);
  if (uploadUrl.protocol !== 'https:') throw new Error('La URL de subida no es segura.');
  const uploaded = await fetch(uploadUrl, { method: 'PUT', credentials: 'omit', headers: { 'Content-Type': authorization.contentType, 'x-upsert': 'false' }, body: file });
  if (!uploaded.ok) throw new Error('No se pudo subir el archivo a Supabase. Revisa el tamaño y vuelve a intentarlo.');
  return request(completePath, { method: 'POST', body: { ticket: authorization.ticket } });
}
