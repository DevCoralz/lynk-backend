export default {
  async fetch(request, env) {
    let response = await env.ASSETS.fetch(request);
    if (response.status === 404) {
      const url = new URL(request.url);
      if (!url.pathname.includes(".")) {
        response = await env.ASSETS.fetch(
          new Request(new URL("/index.html", request.url), request),
        );
      }
    }
    return response;
  },
};
