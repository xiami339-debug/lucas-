export async function figmaNative(frame, exportNode) {
  const warnings=[], assets=[];
  const ratio=393/frame.absoluteBoundingBox.width;
  // 原生尺寸统一取整数 dp，避免还原后的页面出现 64.99、43.97 这类小数
  const number=v=>Math.round(v*ratio);
  const size=v=>v>0?Math.max(1,Math.round(v*ratio)):number(v);
  const color=paint=>{
    const p=paint?.find(p=>p.visible!==false&&(p.opacity??1)>0&&p.type==='SOLID');
    if(!p)return undefined;
    return '#'+[p.color.r,p.color.g,p.color.b].map(v=>Math.round(v*255).toString(16).padStart(2,'0')).join('');
  };
  const isGlyphText=n=>n.type==='TEXT'&&(/icon|图标/i.test(n.name||'')||/icon|awesome|material symbols/i.test(n.style?.fontFamily||''));
  const VECTOR_TYPES=new Set(['VECTOR','BOOLEAN_OPERATION','STAR','ELLIPSE','LINE','POLYGON','REGULAR_POLYGON']);
  const rasterFill=n=>(n.fills||[]).some(p=>p.visible!==false&&(p.type==='IMAGE'||/^GRADIENT_/.test(p.type||'')));
  // 显式「导出」设置（Figma 右侧导出面板添加的切图）优先级最高，自动识别只在没有设置时兜底。
  const hasExport=n=>!!n&&n.visible!==false&&(n.exportSettings||[]).length>0;
  // 子树里是否有显式导出设置的节点：有的话外层编组不能把它整张吞掉，必须拆开让设置生效。
  const hasExportIn=n=>(n.children||[]).some(c=>c.visible!==false&&(hasExport(c)||hasExportIn(c)));
  // 整组视觉素材（蒙版、位图、矢量、渐变、特效、图标）且不含可编辑文字、也没有子级显式导出设置时，
  // 才把整组当成一张切图导出：遮罩/裁切/叠加关系由 Figma 一次渲染正确合成，
  // 避免把编组拆成互相错位的碎片（也让嵌套蒙版组不再重复导出同一批矢量）。
  const visualOnly=(n)=>{
    if(!n||n.visible===false)return false;
    if(n.isMask||rasterFill(n)||(n.effects||[]).some(e=>e.visible!==false))return true;
    if(VECTOR_TYPES.has(n.type))return true;
    if(n.type!=='TEXT'&&(/icon|图标/i.test(n.name||'')||n.exportSettings?.length>0))return true;
    if(isGlyphText(n))return true;
    return (n.children||[]).some(visualOnly);
  };
  const hasEditableText=(n)=>{
    if(!n||n.visible===false)return false;
    if(n.type==='TEXT'&&!isGlyphText(n))return true;
    return (n.children||[]).some(hasEditableText);
  };
  let count=0;
  // 把一个节点整体交给 Figma 渲染成一张图导入；导出失败则留空占位，不让整张画板失败。
  async function cut(n,node,props){
    const src=await exportNode(n.id);
    if(!src){
      // 个别节点 Figma 渲染不出来：保留占位尺寸继续导入，不让整张画板失败。
      warnings.push('图层「'+(n.name||n.type)+'」无法从 Figma 导出，已留空占位。');
      node.type='Spacer';props.width=props.width>0?props.width:1;props.height=props.height>0?props.height:1;
      delete props.background;delete props.borderColor;delete props.borderWidth;
      return node;
    }
    node.type='Image';props.src=src;props.fit='fit';
    delete props.background;delete props.borderColor;delete props.borderWidth;
    if(props.src.length>56*1024*1024)throw new Error('素材 '+n.name+' 超过原生图片大小限制（约 40 MB）。');
    assets.push({nodeId:n.id,name:n.name});
    return node;
  }
  async function visit(n,depth=0){
    if(n.visible===false)return null;
    if(++count>3000||depth>26)throw new Error('图层数量或嵌套过多，请拆分画板后导入。');
    const box=n.absoluteBoundingBox||{};
    const strokeColor=color(n.strokes);
    const props={width:box.width?size(box.width):-1,height:box.height?size(box.height):-1,
      paddingX:number(n.paddingLeft||0),paddingY:number(n.paddingTop||0),gap:number(n.itemSpacing||0),
      radius:number(n.cornerRadius||0),background:color(n.fills),borderColor:strokeColor,borderWidth:strokeColor?number(n.strokeWeight||0):0};
    const node={id:'f'+n.id.replace(/[^a-zA-Z0-9_-]/g,'_'),name:n.name||n.type,text:'',props,children:[]};
    // 第一优先级：Figma 里手动加了导出设置的节点，直接整块切图——不管里面有没有文字、是不是自动布局。
    // 根画板除外：整个画板如果被切成一张图，导进来就没法编辑了。
    if(depth>0&&hasExport(n))return cut(n,node,props);
    const glyph=n.type==='TEXT'&&(/icon|图标/i.test(n.name||'')||/icon|awesome|material symbols/i.test(n.style?.fontFamily||''));
    if(n.type==='TEXT'&&!glyph){
      delete props.background;
      node.type='Text';node.text=n.characters||'';
      Object.assign(props,{fontSize:number(n.style?.fontSize||16),fontWeight:n.style?.fontWeight||400,color:color(n.fills),height:-1,align:({CENTER:'center',RIGHT:'end'})[n.style?.textAlignHorizontal]||'start'});
      // 单行文本：Figma 的文本框宽度恰好贴住文字，Android 字体度量略有差异。
      // 不再把宽度写死放大（放大后会撑破父级 Row/Column 被反向挤压，反而更容易折行），
      // 而是标记 singleLine，由原生渲染端按单行自然宽度绘制并允许溢出，彻底避免被挤成两行。
      const rawFont=n.style?.fontSize||16;
      const singleLine=!(n.characters||'').includes('\n')&&box.height>0&&box.height<=rawFont*1.95;
      if(singleLine)props.singleLine=true;
      return node;
    }
    const vector=VECTOR_TYPES.has(n.type);
    // 位图/渐变填充都按一张图片还原，避免渐变丢成透明占位。
    const bitmap=rasterFill(n);
    const icon=/icon|图标/i.test(n.name||'')&&n.type!=='TEXT';
    // 编组/画板/实例只要整棵子树都是视觉素材、没有可编辑文字、没有自动布局，
    // 且子级没有单独设置导出，就整体切一张图。
    const groupSlice=depth>0&&['GROUP','FRAME','INSTANCE','COMPONENT','COMPONENT_SET'].includes(n.type)&&
      !['HORIZONTAL','VERTICAL'].includes(n.layoutMode)&&!hasEditableText(n)&&visualOnly(n)&&!hasExportIn(n);
    if(vector||bitmap||icon||glyph||groupSlice)return cut(n,node,props);
    node.type=n.layoutMode==='HORIZONTAL'?'Row':'Column';
    let children=(n.children||[]).filter(c=>c.visible!==false);
    const absolute=children.length&&!['HORIZONTAL','VERTICAL'].includes(n.layoutMode);
    if(absolute){props.layout='absolute';props.gap=0;props.paddingX=0;props.paddingY=0;}
    if(n.paddingLeft!==n.paddingRight||n.paddingTop!==n.paddingBottom)warnings.push(n.name+' 的不对称内边距已按左侧和顶部转换。');
    for(const child of children){const converted=await visit(child,depth+1);if(converted){if(absolute){
      let cx=number((child.absoluteBoundingBox?.x||0)-(box.x||0));
      // 居中/右对齐的文字加宽后保持原中心点不变。
      if(converted.type==='Text'&&converted.props.align&&converted.props.align!=='start'&&converted.props.width>0&&child.absoluteBoundingBox?.width>0){
        const delta=converted.props.width-number(child.absoluteBoundingBox.width);
        cx-=converted.props.align==='center'?Math.round(delta/2):delta;
      }
      converted.props.x=cx;converted.props.y=number((child.absoluteBoundingBox?.y||0)-(box.y||0));
    }node.children.push(converted);}}
    if(!node.children.length&&node.type==='Column')node.type='Spacer';
    return node;
  }
  const root=await visit(frame);
  root.type='Column';root.props.width=-1;if(root.props.layout!=='absolute')root.props.height=-1;
  return {root,assets,warnings:[...new Set(warnings)],sourceWidth:frame.absoluteBoundingBox.width,logicalWidth:393};
}
