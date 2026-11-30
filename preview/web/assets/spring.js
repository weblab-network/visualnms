// Layouts consume logical node IDs and undirected port pairs, independently of either UI.
(() => {
  function graph(ids, edges, options) {
    const adjacent = new Map(ids.map(id => [id, new Set()]));
    for (const [a, b] of edges) {
      if (a === b || !adjacent.has(a) || !adjacent.has(b)) continue;
      adjacent.get(a).add(b);
      adjacent.get(b).add(a);
    }
    const name = options.label || String;
    const compare = (a, b) => name(a).localeCompare(name(b), undefined, {numeric:true}) || String(a).localeCompare(String(b));
    const pending = new Set(ids);
    const components = [];
    while (pending.size) {
      const root = pending.has(options.seedId) ? options.seedId :
        [...pending].sort((a,b) => adjacent.get(b).size - adjacent.get(a).size || compare(a,b))[0];
      const layers = [[root]];
      pending.delete(root);
      for (const layer of layers) {
        const next = [];
        for (const id of layer) for (const peer of [...adjacent.get(id)].sort(compare)) {
          if (pending.delete(peer)) next.push(peer);
        }
        if (next.length) layers.push(next);
      }
      components.push(layers);
    }
    return {adjacent, components};
  }

  window.visualnmsLayeredLayout = (ids, edges, options = {}) => {
    const result = new Map();
    const {components} = graph(ids, edges, options);
    const width = options.nodeWidth || 144, height = options.nodeHeight || 55;
    const portrait = options.portrait;
    const laneStep = portrait ? width + 13 : height + 93;
    let offset = 0;
    for (const layers of components) {
      const count = Math.max(...layers.map(layer => layer.length));
      layers.forEach((layer, column) => layer.forEach((id, row) => {
        const lane = offset + (row + (count - layer.length) / 2) * laneStep;
        result.set(id, portrait ? {x:lane, y:column*(height+34)} : {x:column*(width+52), y:lane});
      }));
      offset += count * laneStep + 38;
    }
    return result;
  };

  // Stress majorization: shorten geometric distances toward their graph-hop distances.
  // Stable seeds keep the same topology in the same place on the next monitoring poll.
  window.visualnmsSpringLayout = (ids, edges, options = {}) => {
    const {adjacent, components} = graph(ids, edges, options);
    const result = new Map();
    const width = options.nodeWidth || 144, height = options.nodeHeight || 55;
    const ideal = Math.max(width + 55, height + 70);
    let offset = 0;
    for (const layers of components) {
      const members = layers.flat(), n = members.length;
      const distances = members.map(id => {
        const hops = new Map([[id, 0]]), queue = [id];
        for (const current of queue) for (const neighbor of adjacent.get(current)) {
          if (!hops.has(neighbor)) { hops.set(neighbor, hops.get(current) + 1); queue.push(neighbor); }
        }
        return members.map(other => hops.get(other));
      });
      let points = members.map((id, i) => {
        const angle = 2 * Math.PI * i / n;
        return {x:-Math.cos(angle)*(1+.05*Math.sin(i)), y:Math.sin(angle)};
      });
      for (let step = 0; step < 100 && n > 1; step++) {
        points = points.map((p,i) => {
          let x=0, y=0, weights=0;
          for (let j=0; j<n; j++) {
            if (j===i) continue;
            const q=points[j], dx=p.x-q.x, dy=p.y-q.y, length=Math.max(.0001,Math.hypot(dx,dy));
            const hops=distances[i][j], weight=1/(hops*hops);
            x+=weight*(q.x+hops*dx/length); y+=weight*(q.y+hops*dy/length); weights+=weight;
          }
          return {x:.3*p.x+.7*x/weights, y:.3*p.y+.7*y/weights};
        });
      }
      // Orient the seed toward the left (or the top on a narrow display).
      const cx=points.reduce((s,p)=>s+p.x,0)/n, cy=points.reduce((s,p)=>s+p.y,0)/n;
      const angle=Math.PI-Math.atan2(points[0].y-cy,points[0].x-cx);
      points=points.map(p=>{
        const x=(p.x-cx)*Math.cos(angle)-(p.y-cy)*Math.sin(angle);
        const y=(p.x-cx)*Math.sin(angle)+(p.y-cy)*Math.cos(angle);
        return options.portrait ? {x:y,y:x} : {x,y};
      });
      let scale=ideal;
      for (let i=0;i<n;i++) for (let j=0;j<i;j++) {
        const x=Math.abs(points[i].x-points[j].x)/(width+26);
        const y=Math.abs(points[i].y-points[j].y)/(height+26);
        scale=Math.max(scale,1/Math.max(x,y,.0001));
      }
      const minX=Math.min(...points.map(p=>p.x)), minY=Math.min(...points.map(p=>p.y));
      members.forEach((id,i)=>result.set(id,{x:(points[i].x-minX)*scale,y:offset+(points[i].y-minY)*scale}));
      offset+=(Math.max(...points.map(p=>p.y))-minY)*scale+height+64;
    }
    return result;
  };
})();
