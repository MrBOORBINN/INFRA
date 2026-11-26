export default async (): Promise<Response> => {
  return Response.json(
    { error: 'Image generation and image editing features have been removed.' },
    { status: 410 }
  );
};
