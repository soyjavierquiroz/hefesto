// Extrae lista de rutas definidas en un app o router de Express
export function listRoutes(appOrRouter, base = '') {
  const stack = appOrRouter?._router?.stack || appOrRouter?.stack || [];
  const routes = [];

  for (const layer of stack) {
    if (layer.route && layer.route.path) {
      const methods = Object.keys(layer.route.methods)
        .filter(m => layer.route.methods[m])
        .map(m => m.toUpperCase());
      routes.push({ method: methods.join(','), path: `${base}${layer.route.path}` });
    } else if (layer.name === 'router' && layer.handle) {
      const child = layer.handle;
      // detectar path base aproximado
      const match = layer.regexp && layer.regexp.toString().match(/\\\/([^\\^?$]+)\\\//);
      const sub = match ? `/${match[1]}` : '';
      routes.push(...listRoutes(child, `${base}${sub}`));
    }
  }

  routes.sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method));
  return routes;
}
