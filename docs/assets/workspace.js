// 纯前端演示，仅修改当前页的样例数据。各主机独立保留历史、草稿和转发状态。
(() => {
  const get = id => document.getElementById(id);
  const shot = get('shot');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const local = ['banner.webp','readme.md'];
  const sessions = {
    studio: ['index.html','site.css','main.js'],
    build: ['build.log','dist.zip','release.txt'],
    nas: ['photos.zip','music.flac']
  };
  for (const [name,files] of Object.entries(sessions)) {
    sessions[name] = { files, records: [['pwd','/home/' + name], ['ls',files.join('   ')]], tunnel:false, draft:'', cursor:2 };
  }
  let host = 'studio', pane = 'terminal';
  const input = get('line'), log = get('history');
  const current = () => sessions[host];
  const prompt = () => host + ' ~ $ ';
  function print() {
    log.replaceChildren();
    for (const [key, result] of current().records) {
      const row = document.createElement('div'), prefix = document.createElement('b');
      prefix.textContent = prompt();
      const command = document.createElement('span');
      command.textContent = key;
      row.append(prefix, command);
      const output = document.createElement('p');
      output.textContent = result;
      log.append(row, output);
    }
    shot.querySelector('label').textContent = prompt();
    log.scrollTop = log.scrollHeight;
  }
  function run(cmd) {
    if (!cmd) return;
    const state = current();
    let message;
    switch(cmd) {
      case 'pwd': message = '/home/' + host; break;
      case 'ls': message = state.files.join('   '); break;
      case 'date': message = new Date().toLocaleString('zh-CN'); break;
      case 'clear': state.records.length = 0; break;
      case 'help': message = 'pwd 路径 · ls 文件 · date 时间 · clear 清屏'; break;
      default: message = '演示仅支持 pwd、ls、date、clear、help';
    }
    if (message) state.records.push([cmd,message]);
    if (state.records.length > 32) state.records.shift();
    state.draft = input.value = '';
    state.cursor = state.records.length;
    print();
    if (message && !reduce.matches) {
      log.lastChild.animate([{opacity:.3,transform:'translateY(6px)'},{opacity:1,transform:'none'}],240);
    }
  }
  function renderFiles() {
    const files = current().files;
    function list(id,src,dst) {
      const upload = id === 'here';
      get(id).replaceChildren(...src.map(name => {
        const el = document.createElement('button');
        el.textContent = (upload ? '↑ ' : '↓ ') + name;
        el.setAttribute('aria-label', (upload?'上传 ':'下载 ') + name);
        el.onclick = () => {
          if (dst.includes(name)) { get('transfer').textContent = name + ' 已在目标目录'; return; }
          dst.push(name);
          get('transfer').textContent = (upload?'已模拟上传 ':'已模拟下载 ') + name;
          renderFiles();
          const file = get(upload ? 'there' : 'here').lastElementChild;
          if (!reduce.matches) file.animate([
            {opacity:.35,transform:'translateX('+(upload ? '-22' : '22')+'px)'},
            {opacity:1,transform:'translateX(0)'}
          ],{duration:400,easing:'cubic-bezier(.2,.8,.2,1)'});
          file.focus({preventScroll:true});
        };
        return el;
      }));
    }
    list('here',local,files);
    list('there',files,local);
  }
  const hints = {
    terminal: '按 ls 查看当前目录，也可以输入 help 看支持的命令。',
    files: '点文件名模拟传输，三台主机共用左侧的本地目录。',
    tunnel: '试着打开转发，再换一台主机看看。演示不会占用真实端口。',
    config: '这些是示例配置。切换主机，对比它们的连接地址。'
  };
  function render() {
    get('demoHint').textContent = pane === 'terminal' && host === 'studio'
      ? '切到 build，按 ls 查看文件。这里的操作只影响演示数据。'
      : hints[pane];
    shot.querySelectorAll('[data-host]').forEach(el => el.setAttribute('aria-pressed',el.dataset.host===host));
    shot.querySelectorAll('[data-tool]').forEach(el => {
      const active = el.dataset.tool === pane;
      el.setAttribute('aria-pressed',active);
      get(el.dataset.tool).hidden = !active;
      if (active) get('shotTitle').textContent = host + ' · ' + el.textContent;
    });
    if (pane === 'terminal') { input.value = current().draft; print(); }
    if (pane === 'files') {
      get('transfer').textContent = '选择文件，模拟上传或下载。';
      renderFiles();
    }
    if (pane === 'tunnel') {
      const on = current().tunnel;
      const target = document.createElement('b');
      target.textContent = '3000';
      get('remote').replaceChildren(host, target);
      get('forward').setAttribute('aria-pressed',on);
      get('forward').textContent = on ? '已连接 · 关闭转发' : '模拟开启转发';
    }
    if (pane === 'config') {
      const rows = [['主机',host+'.example'],['端口','22'],['编码','UTF-8'],['认证方式','公钥']];
      get('parameters').replaceChildren(...rows.flatMap(([key,value])=>{
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent=key; dd.textContent=value; return [dt,dd];
      }));
    }
  }
  shot.querySelectorAll('[data-host]').forEach(b => b.onclick = () => { host=b.dataset.host; render(); });
  shot.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => { pane=b.dataset.tool; render(); });
  shot.querySelectorAll('[data-command]').forEach(b => b.onclick = () => {
    pane='terminal'; render(); run(b.dataset.command);
  });
  input.oninput = () => { current().draft=input.value; current().cursor=current().records.length; };
  // Safari 收起地址栏、展开软键盘后，命令行有时仍被键盘工具条盖住。
  // 只在输入框聚焦且可见高度缩小时纠正位置，手动滚动不跟随。
  const viewport = window.visualViewport;
  if (viewport) {
    const revealPrompt = () => {
      if (document.activeElement !== input || viewport.scale !== 1 || viewport.height >= innerHeight) return;
      const y = input.getBoundingClientRect().bottom - viewport.offsetTop;
      if (y > viewport.height - 42) {
        window.scrollBy({top:y - viewport.height * .68, behavior:'instant'});
      }
    };
    input.addEventListener('focus', () => viewport.addEventListener('resize',revealPrompt));
    input.addEventListener('blur', () => viewport.removeEventListener('resize',revealPrompt));
  }
  input.onkeydown = event => {
    if (event.isComposing || !['ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const state=current();
    state.cursor=Math.max(0,Math.min(state.records.length,state.cursor+(event.key==='ArrowUp'?-1:1)));
    input.value=state.records[state.cursor]?.[0] ?? state.draft;
  };
  get('command').onsubmit = event => { event.preventDefault(); run(input.value.trim()); };
  get('forward').onclick = () => { current().tunnel = !current().tunnel; render(); };
  render();

  // 两条初始记录真实排版，CSS 只控制可见范围。首次输入直接接管，避免覆盖草稿。
  if (!reduce.matches) {
    shot.classList.add('boot');
    const finish = () => shot.classList.remove('boot');
    ['pointerdown','focusin','keydown','click'].forEach(type => shot.addEventListener(type,finish,{once:true}));
    get('command').addEventListener('animationend',finish,{once:true});
    reduce.addEventListener('change',finish,{once:true});
  }
  // 只移动机身上的反光，指令行和每个按键始终固定。
  let pending;
  shot.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse' || reduce.matches || pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      const rect = shot.getBoundingClientRect();
      shot.style.setProperty('--light-x', (event.clientX-rect.left)+'px');
      shot.style.setProperty('--light-y', (event.clientY-rect.top)+'px');
    });
  });
  shot.addEventListener('pointerleave', () => {
    cancelAnimationFrame(pending);
    pending = 0;
    shot.style.removeProperty('--light-x');
    shot.style.removeProperty('--light-y');
  });
})();

// 界面截图只加载当前页，跟随站点的手动主题和系统偏好。
(() => {
  const preview = document.getElementById('features');
  const tabs = [...preview.querySelectorAll('[role="tab"]')];
  const panel = document.getElementById('workspace');
  const screen = panel.querySelector('button');
  const image = screen.querySelector('img');
  const zoom = document.getElementById('zoom');
  const zoomImage = zoom.querySelector('img');
  const system = matchMedia('(prefers-color-scheme: dark)');
  let current = tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');

  function render() {
    const tab = tabs[current];
    const name = tab.textContent;
    const mode = document.documentElement.dataset.theme;
    const dark = mode ? mode === 'dark' : system.matches;
    image.src = 'assets/img/workspace-1/' + tab.dataset.view + (dark ? '-dark' : '') + '.webp';
    image.alt = 'AzTerm 1.0 ' + name + '界面';
    screen.setAttribute('aria-label', '放大' + name + '预览');
    panel.setAttribute('aria-labelledby', tab.id);
    preview.querySelector('.preview-caption').textContent = tab.dataset.caption;
    if (zoom.open) {
      zoom.querySelector('#zoomLabel span').textContent = name;
      zoomImage.src = image.src;
      zoomImage.alt = image.alt;
      zoom.querySelector('.zoom-body').scrollLeft = 0;
    }
  }

  function select(index) {
    current = (index + tabs.length) % tabs.length;
    tabs.forEach((tab, i) => {
      tab.tabIndex = i === current ? 0 : -1;
      tab.setAttribute('aria-selected', String(i === current));
    });
    render();
  }

  const stacked = matchMedia('(min-width: 901px)');
  const orient = () => preview.querySelector('[role="tablist"]').setAttribute('aria-orientation', stacked.matches ? 'vertical' : 'horizontal');
  stacked.addEventListener('change', orient);
  orient();
  function navigate(event) {
    if (event.target.matches('.zoom-body') && event.target.scrollWidth > event.target.clientWidth) return;
    const targets = { ArrowLeft:current - 1, ArrowRight:current + 1, Home:0, End:tabs.length - 1 };
    if (!zoom.open && stacked.matches) {
      targets.ArrowUp = current - 1;
      targets.ArrowDown = current + 1;
    }
    if (!(event.key in targets) || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    select(targets[event.key]);
    if (!zoom.open) tabs[current].focus();
  }
  tabs.forEach((tab, i) => {
    tab.onclick = () => select(i);
    tab.onkeydown = navigate;
  });
  let opener, closing;
  function closePreview(event) {
    event?.preventDefault();
    if (closing || !zoom.open) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const frames = [{opacity:getComputedStyle(zoom).opacity}, {opacity:0}];
    if (!reduced) frames[1].transform = 'scale(.98)';
    closing = zoom.animate(frames, {duration:reduced ? 130 : 185, easing:'ease-in'});
    closing.onfinish = () => zoom.close();
  }
  zoom.oncancel = closePreview;
  zoom.onclose = () => {
    closing?.cancel();
    closing = null;
    opener?.focus({preventScroll:true});
  };
  document.getElementById('enlarge').onclick = screen.onclick = event => {
    opener = event.currentTarget;
    zoom.showModal();
    render();
  };
  zoom.querySelectorAll('[data-step]').forEach(b => b.onclick = () => select(current + Number(b.dataset.step)));
  zoom.onkeydown = navigate;
  document.getElementById('zoomClose').onclick = closePreview;
  zoom.onclick = e => { if (e.target === zoom) closePreview(); };
  new MutationObserver(render).observe(document.documentElement, { attributes:true, attributeFilter:['data-theme'] });
  system.addEventListener?.('change', render);
  render();
})();

// 下载区只认正式发布的安装包。
(() => {
  // iOS 可能报告 MacIntel，桌面模式的 iPad 还会使用 Mac UA。
  // 仅在识别 Mac 时检查触摸点，避免误判带触屏的 Windows 电脑。
  var platform = navigator.platform || navigator.userAgent;
  var mobile = navigator.userAgentData?.mobile || /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent);
  var isMac = !mobile && /Mac/.test(platform) && !navigator.maxTouchPoints;
  var isWin = !mobile && /Win/.test(platform);
  var needsChoice = !isMac && !isWin;
  if (needsChoice) {
    var action = document.getElementById("dlPrimary");
    action.href="#download";
    action.querySelector("b").textContent="选择桌面版本";
  }
  document.getElementById("dlWin").classList.toggle("primary", isWin);
  document.getElementById("dlMac").classList.toggle("primary", isMac);
  if (isMac) document.getElementById("dlPrimaryOS").textContent = "macOS";
  if (isMac) document.querySelector("#dlPrimary svg").replaceWith(document.querySelector("#dlMac svg").cloneNode(true));
  if (needsChoice) document.querySelector("#dlPrimary svg").remove();

  // 预览截图固定来自 1.0。版本接口暂时不可用时，保留已发布的版本信息和 Releases 链接。
  function showRelease(tag, date) {
    var version = String(tag).replace(/^v/i, "");
    if (!/^\d+\.\d+\.\d+$/.test(version) || Number(version.split(".")[0]) < 1) return;
    var published = date && !isNaN(Date.parse(date))
      ? new Date(date).toLocaleDateString('sv-SE', { timeZone:'Asia/Shanghai' }) : '';
    document.getElementById("verLine").textContent =
      "正式版 v" + version + (published ? " · " + published + " 发布" : "");
  }

  // 版本号先问自己的后端（国内直达），只为了把版本号显示出来；安装包仍在 GitHub
  fetch("https://api.azi36.com/release/az-term", { cache: "no-store" })
    .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
    .then(function (rel) {
      if (!rel || !rel.version || releaseLoaded) return;
      showRelease(rel.version, rel.pubDate);
    })
    .catch(function () {});

  var releaseLoaded = false;
  // 再问 GitHub 拿安装包直链和体积；拉不动就保留 releases 页兜底
  fetch("https://api.github.com/repos/Azi-Labs/Az-terminal-tools/releases/latest")
    .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
    .then(function (rel) {
      if (!rel || !/^v?[1-9]\d*\.\d+\.\d+$/.test(rel.tag_name) || rel.draft || rel.prerelease || !Array.isArray(rel.assets)) return;
      releaseLoaded = true;
      var assets = rel.assets;
      var find = function (re) {
        var hit = assets.filter(function (a) { return re.test(a.name); })[0];
        return hit && hit.browser_download_url;
      };
      var win = find(/\.msi$/i) || find(/\.exe$/i);
      var mac = find(/\.dmg$/i);
      var size = function (url) {
        var hit = assets.filter(function (a) { return a.browser_download_url === url; })[0];
        return hit ? " · " + Math.round(hit.size / 1048576) + " MB" : "";
      };
      showRelease(rel.tag_name, rel.published_at);
      if (win) {
        document.getElementById("dlWin").href = win;
        document.getElementById("dlWinHint").textContent = (/\.exe$/i.test(win) ? ".exe" : ".msi") + " 安装包 · " + rel.tag_name + size(win);
      }
      if (mac) {
        document.getElementById("dlMac").href = mac;
        document.getElementById("dlMacHint").textContent = ".dmg 通用包 · " + rel.tag_name + size(mac);
      }
      var primary = isMac ? mac : win;
      if (primary && !needsChoice) {
        document.getElementById("dlPrimary").href = primary;
      }
    })
    .catch(function () {});
})();
