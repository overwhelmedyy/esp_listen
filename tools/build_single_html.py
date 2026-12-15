"""
把网页版打包成一个可以直接双击打开的 .html（数据压缩后嵌在文件里，不需要服务器）
  python3 build_single_html.py study out/esp_listen_study.html
  python3 build_single_html.py plain out/esp_listen.html

原理：index.html 用 fetch('xxx.json') 读数据；这里把所有 json 用 gzip 压缩、base64 后放进页面，
再在页面最前面注入一段脚本接管 fetch，用浏览器自带的 DecompressionStream 解压。
"""
import base64, gzip, json, os, sys, glob

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")

def main():
    flavor, out = sys.argv[1], sys.argv[2]
    dirs = [os.path.join(ROOT, "web" if flavor == "study" else "web_plain"), os.path.join(ROOT, "web_shared")]
    files = {}
    for d in dirs:
        for f in glob.glob(os.path.join(d, "**", "*.json"), recursive=True):
            rel = os.path.relpath(f, d).replace(os.sep, "/")
            if rel.startswith("ai/"): continue
            files.setdefault(rel, open(f, encoding="utf-8").read())
    blob = base64.b64encode(gzip.compress(json.dumps(files, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), 9)).decode()
    html = open(os.path.join(dirs[0], "index.html"), encoding="utf-8").read()
    # 页面引用的共用脚本（stats.js）直接嵌进来
    for d in dirs:
        for f in glob.glob(os.path.join(d, "*.js")):
            tag = f'<script src="{os.path.basename(f)}"></script>'
            if tag in html:
                html = html.replace(tag, "<script>\n" + open(f, encoding="utf-8").read().replace("</script", "<\\/script") + "\n</script>")
    shim = """<script>
/* 单文件版：数据嵌在页面里，接管对 .json 的 fetch */
(function () {
  const realFetch = window.fetch ? window.fetch.bind(window) : null;
  let bundle = null;
  function load() {
    if (bundle) return bundle;
    bundle = (async () => {
      if (typeof DecompressionStream === 'undefined') throw new Error('浏览器版本太旧，请用新版 Chrome / Edge / Safari / Firefox 打开');
      const b64 = document.getElementById('bundle').textContent.trim();
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      return JSON.parse(await new Response(stream).text());
    })();
    return bundle;
  }
  window.fetch = async function (url, opts) {
    const u = String(url).replace(/^\\.\\//, '').split('?')[0];
    if (/\\.json$/.test(u) && !/^[a-z]+:/i.test(u)) {
      const data = await load();
      if (u in data) return new Response(data[u], { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response('', { status: 404 });
    }
    return realFetch ? realFetch(url, opts) : Promise.reject(new Error('fetch unavailable'));
  };
})();
</script>
"""
    data_tag = f'<script type="application/octet-stream" id="bundle">\n{blob}\n</script>\n'
    i = html.index("<head>") + len("<head>")
    html = html[:i] + "\n" + data_tag + shim + html[i:]
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    open(out, "w", encoding="utf-8").write(html)
    print(out, f"{len(html) / 1e6:.1f} MB", len(files), "data files")

if __name__ == "__main__":
    main()
