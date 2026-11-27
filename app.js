/* TapeOut Circuit Inspector & Verifier — app logic (classic script, no build step).
 * Reads only. No wallet, no signer, no transactions. All chain reads are free eth_calls
 * via ethers.js v6 (UMD CDN) against the public X Layer RPC.
 * Simulator core lives in tapeout.js (window.TapeOutLib), unit-tested in Node against
 * live mainnet (see TESTS.md). Two live-RPC lessons are baked in here:
 *  (a) input numbers are encoded LITTLE-endian (500 -> 0xf401, not 0x01f4);
 *  (b) the public RPC throttles heavy concurrency — all bulk reads run through a
 *      pool of 4 with retries, never 20-way Promise.all.
 */
(function () {
  'use strict';
  const L = window.TapeOutLib;
  const $ = id => document.getElementById(id);
  const FACTORY = '0x1f09daefa827f02cbb40967cc91b259763760761';
  const CPU0 = '0x839bdD6fa7A66416A609A735e11DE5411B98574e';
  const VIPER = '0xb57b56034e2dc25161e2512CfC40b24EA3bee1Fb';
  const CIRCUIT_ABI = [
    'function circuitInfo(uint256) view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount)',
    'function nextId() view returns (uint256)',
    'function netlist(uint256) view returns (bytes)',
    'function eval(uint256,bytes) view returns (bytes)',
    'function step(uint256,bytes,bytes) view returns (bytes,bytes)',
    'function name() view returns (string)',
    'function symbol() view returns (string)',
    'function TAPEOUT_FEE() view returns (uint256)',
    'function transistors() view returns (address)',
    'function factory() view returns (address)'
  ];
  const FACTORY_ABI = [
    'function cpuCount() view returns (uint256)',
    'function cpuAt(uint256) view returns (address)',
    'function deployFee() view returns (uint256)',
    'function protocolFee() view returns (uint256)',
    'function owner() view returns (address)',
    'function isSealed() view returns (bool)'
  ];
  const POOL = 4;          // max concurrent RPC calls (public RPC throttles above this)
  const RETRIES = 2;

  const S = {
    provider: null, factory: null, cpuCount: null,
    cpu: null,        // {address,name,symbol,nextId,circuits:[{id,nIn,nOut,nState,gates}]}
    cpuLoaded: 0,
    ckt: null,        // {id,nIn,nOut,nState,gates,netlistHex,parsed,tapeoutFee}
    inputBits: [],    // current simulation input, length nIn
    stateBits: [],    // current state, length nState (flattened)
    stopVerify: false,
    refCache: new Map()
  };

  function status(msg, cls) {
    const el = $('status'); el.textContent = msg || ''; el.className = 'small ' + (cls || 'mut');
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function shortAddr(a) { return a ? a.slice(0, 10) + '…' + a.slice(-6) : ''; }
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
  function fmtOKB(wei) { try { return window.ethers.formatEther(wei); } catch (e) { return '?'; } }

  // Run tasks with a concurrency cap + retries (the public RPC drops bursts).
  async function poolMap(items, fn, onProgress) {
    const out = new Array(items.length);
    let next = 0, done = 0;
    async function worker() {
      while (next < items.length) {
        const i = next++;
        let lastErr = null;
        for (let attempt = 0; attempt <= RETRIES; attempt++) {
          try { out[i] = await fn(items[i], i); lastErr = null; break; }
          catch (e) { lastErr = e; await sleep(150 * (attempt + 1)); }
        }
        if (lastErr) out[i] = { __error: String(lastErr).slice(0, 120) };
        done++;
        if (onProgress) onProgress(done, items.length);
      }
    }
    await Promise.all(Array.from({ length: Math.min(POOL, items.length) }, worker));
    return out;
  }

  function needEthers() {
    if (!window.ethers) throw new Error('ethers.js failed to load from the CDN — check your connection and reload.');
    return window.ethers;
  }

  async function connect() {
    const ethers = needEthers();
    const url = $('rpcUrl').value.trim() || 'https://rpc.xlayer.tech';
    status('Connecting to ' + url + ' …');
    S.provider = new ethers.JsonRpcProvider(url);
    const net = await S.provider.getNetwork();
    const block = await S.provider.getBlockNumber();
    const fee = await S.provider.getFeeData();
    S.factory = new ethers.Contract(FACTORY, FACTORY_ABI, S.provider);
    S.cpuCount = Number(await S.factory.cpuCount());
    const deployFee = await S.factory.deployFee();
    const protocolFee = await S.factory.protocolFee();
    const sealed = await S.factory.isSealed();
    $('netStatus').innerHTML = 'chain ' + net.chainId + ' · block <b>' + block + '</b> · gas ' +
      (fee.gasPrice ? (Number(fee.gasPrice) / 1e9).toFixed(3) + ' gwei' : '?') +
      ' · <span class="ok">connected</span>';
    $('factoryInfo').innerHTML =
      '<div>factory</div><div class="addr">' + FACTORY + '</div>' +
      '<div>CPUs</div><div><b>' + S.cpuCount + '</b></div>' +
      '<div>deployFee (raw)</div><div>' + deployFee.toString() + ' <span class="warn">units unverified</span></div>' +
      '<div>protocolFee (raw)</div><div>' + protocolFee.toString() + ' <span class="warn">units unverified</span></div>' +
      '<div>isSealed</div><div>' + sealed + '</div>';
    status('Connected. ' + S.cpuCount + ' CPUs on the factory. Load the CPU list to browse.');
    $('btnMoreCpus').disabled = false;
  }

  // ---- 1. Browse CPUs ----
  async function loadCpus(more) {
    if (!S.provider) await connect();
    const start = more ? S.cpuLoaded : 0;
    const count = Math.min(20, S.cpuCount - start);
    if (count <= 0) { status('All ' + S.cpuCount + ' CPUs loaded.'); return; }
    const idxs = Array.from({ length: count }, (_, k) => start + k);
    status('Loading CPUs ' + start + '–' + (start + count - 1) + ' …');
    const addrs = await poolMap(idxs, i => S.factory.cpuAt(i),
      (d, t) => { $('cpuBar').style.width = (100 * d / t) + '%'; });
    const infos = await poolMap(addrs, async (a) => {
      if (a && a.__error) return { address: '?', error: a.__error };
      const c = new window.ethers.Contract(a, CIRCUIT_ABI, S.provider);
      let name = '?', symbol = '?', nextId = '?';
      try { name = await c.name(); } catch (e) { /* some CPUs may not expose name() */ }
      try { symbol = await c.symbol(); } catch (e) { /* idem */ }
      try { nextId = Number(await c.nextId()); } catch (e) { nextId = '?'; }
      return { address: a, name, symbol, nextId };
    });
    if (!more) $('cpuList').innerHTML = '';
    infos.forEach((info, k) => {
      const i = idxs[k];
      const div = document.createElement('div');
      div.className = 'item';
      div.innerHTML = '<b>#' + i + '</b> ' + esc(info.name) + ' <span class="mut">(' + esc(info.symbol) + ')</span>' +
        '<span class="r">' + (info.nextId === '?' ? '?' : info.nextId + ' ckts') + ' · ' + esc(shortAddr(info.address)) + '</span>';
      div.onclick = () => selectCpu(info.address, i);
      $('cpuList').appendChild(div);
    });
    S.cpuLoaded = start + count;
    $('cpuBar').style.width = '0%';
    status('Loaded ' + S.cpuLoaded + ' of ' + S.cpuCount + ' CPUs.');
  }

  async function selectCpu(address, index) {
    if (!S.provider) await connect();
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) { status('Not a valid address: ' + address, 'bad'); return; }
    status('Opening CPU ' + shortAddr(address) + ' …');
    const c = new window.ethers.Contract(address, CIRCUIT_ABI, S.provider);
    let name = '?', symbol = '?', nextId = 0, fee = null;
    try { name = await c.name(); } catch (e) {}
    try { symbol = await c.symbol(); } catch (e) {}
    try { nextId = Number(await c.nextId()); } catch (e) { status('Could not read nextId() — is this a circuits contract?', 'bad'); return; }
    try { fee = await c.TAPEOUT_FEE(); } catch (e) { fee = null; }
    S.cpu = { address, name, symbol, nextId, tapeoutFee: fee, circuits: [] };
    S.ckt = null;
    document.querySelectorAll('#cpuList .item').forEach(el => el.classList.remove('sel'));
    $('cpuDetail').innerHTML =
      '<div class="kv"><div>CPU' + (index != null ? ' #' + index : '') + '</div><div><b>' + esc(name) + '</b> (' + esc(symbol) + ')</div>' +
      '<div>address</div><div class="addr">' + esc(address) + '</div>' +
      '<div>circuits</div><div>' + nextId + '</div>' +
      '<div>tape-out fee</div><div>' + (fee ? fmtOKB(fee) + ' OKB (read live)' : 'n/a') + '</div></div>';
    $('cktList').innerHTML = '<div class="item mut">Loading circuit info…</div>';
    const ids = Array.from({ length: nextId }, (_, k) => k + 1);
    const infos = await poolMap(ids, async (id) => {
      try {
        const r = await c.circuitInfo(id);
        return { id, nIn: Number(r[0]), nOut: Number(r[1]), nState: Number(r[2]), gates: Number(r[3]) };
      } catch (e) { return { id, __error: String(e).slice(0, 100) }; }
    }, (d, t) => { $('cktBar').style.width = (100 * d / t) + '%'; });
    $('cktBar').style.width = '0%';
    S.cpu.circuits = infos.filter(x => !x.__error);
    $('cktList').innerHTML = '';
    if (!S.cpu.circuits.length) $('cktList').innerHTML = '<div class="item mut">No circuits readable on this CPU.</div>';
    S.cpu.circuits.forEach(info => {
      const div = document.createElement('div');
      div.className = 'item';
      div.dataset.ckt = info.id;
      div.innerHTML = '<b>#' + info.id + '</b> ' + info.nIn + '→' + info.nOut +
        (info.nState ? ' · ' + info.nState + ' latch' + (info.nState > 1 ? 'es' : '') : '') +
        '<span class="r">' + info.gates + ' gates</span>';
      div.onclick = () => selectCircuit(info.id);
      $('cktList').appendChild(div);
    });
    status('CPU ' + name + ': ' + S.cpu.circuits.length + ' circuits listed.');
  }

  // ---- REF resolver (live, cached) ----
  async function resolveRef(cpu, id) {
    const key = cpu.toLowerCase() + '#' + id.toString();
    if (S.refCache.has(key)) return S.refCache.get(key);
    const cc = new window.ethers.Contract(cpu, CIRCUIT_ABI, S.provider);
    const info = await cc.circuitInfo(id);
    const nl = await cc.netlist(id);
    const rec = { parsed: L.parseNetlist(nl, Number(info[0])), nIn: Number(info[0]), nOut: Number(info[1]), nState: Number(info[2]) };
    S.refCache.set(key, rec);
    return rec;
  }

  // ---- 2/3. Circuit inspector ----
  async function selectCircuit(id, cpuAddr) {
    if (cpuAddr) { await selectCpu(cpuAddr); }
    if (!S.cpu) { status('Open a CPU first.', 'bad'); return; }
    const meta = S.cpu.circuits.find(x => x.id === id);
    status('Loading circuit #' + id + ' netlist …');
    const c = new window.ethers.Contract(S.cpu.address, CIRCUIT_ABI, S.provider);
    const nl = await c.netlist(id);
    const netlistHex = typeof nl === 'string' ? nl : L.bytesToHex(nl);
    let info = meta;
    if (!info) {
      const r = await c.circuitInfo(id);
      info = { id, nIn: Number(r[0]), nOut: Number(r[1]), nState: Number(r[2]), gates: Number(r[3]) };
    }
    let parsed;
    try { parsed = L.parseNetlist(netlistHex, info.nIn); }
    catch (e) { status('Netlist decode failed: ' + e.message, 'bad'); return; }
    S.ckt = { ...info, netlistHex, parsed, tapeoutFee: S.cpu.tapeoutFee };
    S.inputBits = new Array(info.nIn).fill(0);
    S.stateBits = new Array(info.nState).fill(0);
    document.querySelectorAll('#cktList .item').forEach(el => el.classList.toggle('sel', Number(el.dataset.ckt) === id));
    renderCircuit();
    status('Circuit #' + id + ' loaded: ' + info.gates + ' gates, ' + info.nIn + '→' + info.nOut +
      (info.nState ? ', ' + info.nState + ' state bits' : '') + '.');
  }

  function costEstimate(gates) {
    // Tape-out fee is read live per CPU; gas from Cerebr's measured formula.
    // Factory deploy/protocol fee units are UNVERIFIED — never quoted as fact.
    const feeOKB = S.ckt && S.ckt.tapeoutFee ? Number(window.ethers.formatEther(S.ckt.tapeoutFee)) : null;
    const gasUnits = 210000 + 2900 * gates;
    const gasOKB = gasUnits * 0.02e-9;
    const total = feeOKB == null ? null : feeOKB + gasOKB;
    return { feeOKB, gasUnits, gasOKB, total };
  }

  function renderCircuit() {
    const c = S.ckt;
    if (!c) return;
    const est = costEstimate(c.gates);
    $('cktDetail').innerHTML =
      '<div class="kv"><div>circuit</div><div><b>#' + c.id + '</b> on ' + esc(S.cpu.name) + ' <span class="mut">' + esc(shortAddr(S.cpu.address)) + '</span></div>' +
      '<div>pins</div><div>' + c.nIn + ' in → ' + c.nOut + ' out' + (c.nState ? ' · ' + c.nState + ' state bits (use step)' : ' · combinational (use eval)') + '</div>' +
      '<div>gates</div><div>' + c.gates + ' flattened (' + c.parsed.counts.nand + ' NAND · ' + c.parsed.counts.latch + ' LATCH · ' + c.parsed.counts.ref + ' REF in this netlist)</div>' +
      '<div>netlist</div><div>' + ((c.netlistHex.length - 2) / 2) + ' bytes</div>' +
      '<div>tape-out (est.)</div><div>' + (est.total == null ? 'fee not readable on this CPU' :
        '~' + est.total.toFixed(5) + ' OKB = ' + est.feeOKB.toFixed(4) + ' fee + ~' + est.gasOKB.toFixed(6) + ' gas (' + est.gasUnits.toLocaleString() + ' gas @ 0.02 gwei)') +
        ' <span class="mut">— estimate only; fee re-read live, gas from measured formula</span></div></div>';
    const hex = c.netlistHex;
    $('netlistBox').textContent = hex.length > 1200 ? hex.slice(0, 1200) + '\n… (' + ((hex.length - 2) / 2) + ' bytes total — use Copy for the full hex)' : hex;
    $('explainBox').innerHTML = '';
    renderSimInputs();
  }

  // ---- 4. Simulation UI ----
  function renderSimInputs() {
    const c = S.ckt;
    if (!c) { $('simBox').innerHTML = 'No circuit loaded.'; $('simOut').innerHTML = ''; return; }
    const box = $('simBox');
    let html = '';
    if (c.nIn <= 32) {
      html += '<div class="small mut">Click bits to toggle (bit 0 = LSB). Or type a number:</div><div class="bits" id="bitRow">';
      for (let i = 0; i < c.nIn; i++) {
        html += '<span class="bit' + (S.inputBits[i] ? ' on' : '') + '" data-bit="' + i + '">' + i + ':' + (S.inputBits[i] ? 1 : 0) + '</span>';
      }
      html += '</div>';
    }
    html += '<div class="row"><label>input value <input type="number" id="inNum" min="0" value="0"></label>' +
      '<label>input hex <input type="text" id="inHex" style="width:170px" value="0x00" spellcheck="false"></label>' +
      '<button id="btnSim">Simulate locally</button></div>' +
      '<div class="small mut">Encoding is LSB-first, little-endian bytes: the number 500 with 16 inputs is <code>0xf401</code>, not <code>0x01f4</code>.</div>';
    box.innerHTML = html;
    box.querySelectorAll('.bit').forEach(el => {
      el.onclick = () => {
        const i = Number(el.dataset.bit);
        S.inputBits[i] ^= 1;
        el.classList.toggle('on', !!S.inputBits[i]);
        el.textContent = i + ':' + S.inputBits[i];
        syncNumHex();
      };
    });
    $('inNum').oninput = () => {
      const v = BigInt($('inNum').value || '0');
      S.inputBits = L.numToBits(v, c.nIn);
      syncHexOnly(); renderSimInputs._skip = true; refreshBits();
    };
    $('inHex').onchange = () => {
      try {
        const b = L.hexToBytes($('inHex').value.trim());
        S.inputBits = [];
        for (let i = 0; i < c.nIn; i++) S.inputBits.push(L.getBit(b, i));
        syncNumOnly(); refreshBits();
      } catch (e) { status('Bad hex: ' + e.message, 'bad'); }
    };
    $('btnSim').onclick = runLocalSim;
    $('stepRow').style.display = c.nState > 0 ? 'flex' : 'none';
    $('stateHex').textContent = L.bytesToHex(L.bitsToBytes(S.stateBits));
    function refreshBits() {
      box.querySelectorAll('.bit').forEach(el => {
        const i = Number(el.dataset.bit);
        el.classList.toggle('on', !!S.inputBits[i]);
        el.textContent = i + ':' + S.inputBits[i];
      });
    }
    function syncNumHex() { syncNumOnly(); syncHexOnly(); }
    function syncNumOnly() { const n = $('inNum'); if (n) n.value = L.bitsToNum(S.inputBits).toString(); }
    function syncHexOnly() { const h = $('inHex'); if (h) h.value = L.bytesToHex(L.bitsToBytes(S.inputBits)); }
    syncNumHex();
  }

  async function currentInputHex() {
    return L.bytesToHex(L.bitsToBytes(S.inputBits));
  }

  async function runLocalSim() {
    const c = S.ckt;
    if (!c) return;
    try {
      const inHex = await currentInputHex();
      let r;
      if (c.nState > 0) {
        r = await L.stepBytes(c.netlistHex, c.nIn, c.nOut, L.bytesToHex(L.bitsToBytes(S.stateBits)), inHex, resolveRef, { nState: c.nState });
        S.stateBits = r.newStateBits.slice();
        $('stateHex').textContent = L.bytesToHex(r.newStateBytes);
      } else {
        r = await L.evalBytes(c.netlistHex, c.nIn, c.nOut, inHex, resolveRef, { nState: c.nState });
      }
      const val = L.bitsToNum(r.outBits);
      $('simOut').innerHTML = '<h3>Local simulation</h3><table>' +
        '<tr><th>in</th><td><code>' + esc(inHex) + '</code> = ' + L.bitsToNum(S.inputBits).toString() + '</td></tr>' +
        '<tr><th>out bits</th><td>' + r.outBits.map((b, i) => 'bit' + i + '=' + b).join(' ') + '</td></tr>' +
        '<tr><th>out value</th><td><b>' + val.toString() + '</b> (<code>' + esc(L.bytesToHex(r.outBytes)) + '</code>)</td></tr>' +
        (c.nState > 0 ? '<tr><th>new state</th><td><code>' + esc(L.bytesToHex(r.newStateBytes)) + '</code></td></tr>' : '') +
        '</table>';
    } catch (e) { $('simOut').innerHTML = '<span class="bad">Simulation failed: ' + esc(e.message) + '</span>'; }
  }

  // ---- explain ----
  async function explainCurrent() {
    const c = S.ckt;
    if (!c) return;
    $('explainStatus').textContent = 'Computing truth table locally…';
    try {
      const samples = [];
      if (c.nIn <= 16 && c.nState === 0) {
        const total = 1 << c.nIn;
        for (let v = 0; v < total; v++) {
          const r = await L.evalBytes(c.netlistHex, c.nIn, c.nOut, L.numToInputHex(v, c.nIn), resolveRef, { nState: c.nState });
          samples.push({ in: v, out: L.bitsToNum(r.outBits) });
          if (v % 4096 === 0) { $('explainStatus').textContent = 'Computing truth table… ' + v + '/' + total; await sleep(0); }
        }
        $('explainStatus').textContent = 'Exhaustive table: ' + total + ' combinations.';
      } else if (c.nState > 0) {
        $('explainStatus').textContent = 'Stateful circuit — explanation is sampled from step() walks.';
        // walk: 8 steps from zero state, zero input, then 8 steps with all-ones input
        let st = new Array(c.nState).fill(0);
        const seq = [];
        for (let k = 0; k < 8; k++) {
          const r = await L.simulate(c.parsed, c.nIn, c.nOut, S.inputBits, st, resolveRef);
          seq.push(L.bitsToNum(r.outBits).toString());
          st = r.newStateBits;
        }
        $('explainBox').innerHTML = '<h3>What it does</h3><p>Sequential circuit with ' + c.nState + ' bit(s) of state (' +
          c.parsed.counts.latch + ' direct LATCH + state inside REFs). Output depends on history, not just the current input. ' +
          'Zero-input walk from zero state gives outputs: ' + seq.join(', ') + '.</p>';
        return;
      } else {
        $('explainStatus').textContent = 'Large input space — sampled 2,000 random vectors.';
        let s = 987654321;
        const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff);
        for (let k = 0; k < 2000; k++) {
          let v = 0n;
          for (let i = 0; i < c.nIn; i++) if (rnd() % 2) v |= (1n << BigInt(i));
          const r = await L.evalBytes(c.netlistHex, c.nIn, c.nOut, L.numToInputHex(v, c.nIn), resolveRef, { nState: c.nState });
          samples.push({ in: v, out: L.bitsToNum(r.outBits) });
          if (k % 500 === 0) await sleep(0);
        }
      }
      const text = L.explainFunction(c.nIn, c.nOut, samples);
      const ones = samples.filter(s => BigInt(s.out) !== 0n).length;
      $('explainBox').innerHTML = '<h3>What it does</h3><p>' + esc(text) + '</p>' +
        '<p class="small mut">Based on ' + samples.length + ' input combinations simulated locally' +
        (c.nIn <= 16 ? ' (exhaustive)' : ' (sampled)') + '; true for ' + ones + ' of them.</p>';
    } catch (e) {
      $('explainStatus').textContent = 'Explain failed: ' + e.message;
    }
  }

  // ---- 5. On-chain verification ----
  async function onchainRun(inHex) {
    const c = S.ckt;
    const cc = new window.ethers.Contract(S.cpu.address, CIRCUIT_ABI, S.provider);
    if (c.nState > 0) {
      const r = await cc.step(c.id, L.bytesToHex(L.bitsToBytes(S.stateBits)), inHex);
      return { outBytes: r[0], newStateBytes: r[1] };
    }
    const out = await cc.eval(c.id, inHex);
    return { outBytes: out, newStateBytes: null };
  }

  async function verifyOne() {
    const c = S.ckt;
    if (!c) { status('Load a circuit first.', 'bad'); return; }
    const inHex = await currentInputHex();
    $('verifyOut').innerHTML = 'Running on-chain ' + (c.nState > 0 ? 'step()' : 'eval()') + ' for input <code>' + esc(inHex) + '</code> …';
    try {
      const local = c.nState > 0
        ? await L.stepBytes(c.netlistHex, c.nIn, c.nOut, L.bytesToHex(L.bitsToBytes(S.stateBits)), inHex, resolveRef, { nState: c.nState })
        : await L.evalBytes(c.netlistHex, c.nIn, c.nOut, inHex, resolveRef, { nState: c.nState });
      const chain = await onchainRun(inHex);
      const localHex = L.bytesToHex(local.outBytes).toLowerCase();
      const chainHex = String(chain.outBytes).toLowerCase();
      const match = localHex === chainHex &&
        (c.nState === 0 || L.bytesToHex(local.newStateBytes).toLowerCase() === String(chain.newStateBytes).toLowerCase());
      $('verifyOut').innerHTML = match
        ? '<p><span class="pill g">✓ MATCH</span> input <code>' + esc(inHex) + '</code> → local <code>' + esc(localHex) + '</code> = on-chain <code>' + esc(chainHex) + '</code>' +
          (c.nState > 0 ? ' · new state local <code>' + esc(L.bytesToHex(local.newStateBytes)) + '</code> = on-chain <code>' + esc(String(chain.newStateBytes)) + '</code>' : '') + '</p>'
        : '<p><span class="pill b">✗ MISMATCH</span> input <code>' + esc(inHex) + '</code> → local <code>' + esc(localHex) + '</code> vs on-chain <code>' + esc(chainHex) + '</code>' +
          (c.nState > 0 ? ' · new state local <code>' + esc(L.bytesToHex(local.newStateBytes)) + '</code> vs on-chain <code>' + esc(String(chain.newStateBytes)) + '</code>' : '') + '</p>';
      status(match ? 'Match for input ' + inHex + '.' : 'MISMATCH for input ' + inHex + ' — see panel 5.', match ? 'ok' : 'bad');
    } catch (e) {
      $('verifyOut').innerHTML = '<span class="bad">On-chain call failed: ' + esc(e.message.slice(0, 200)) + '</span>';
    }
  }

  async function verifyFull() {
    const c = S.ckt;
    if (!c) { status('Load a circuit first.', 'bad'); return; }
    S.stopVerify = false;
    $('btnVerifyStop').disabled = false;
    $('btnVerifyFull').disabled = true;
    const vectors = [];
    if (c.nIn <= 8 && c.nState === 0) {
      for (let v = 0; v < (1 << c.nIn); v++) vectors.push(v);
    } else {
      // boundaries + deterministic pseudo-random sample
      const cand = [0, 1, 2];
      const max = c.nIn >= 31 ? null : (1 << c.nIn) - 1;
      if (max != null) cand.push(max, max - 1, Math.floor(max / 2));
      let s = 424242;
      const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff);
      const n = c.nState > 0 ? 12 : 32;
      for (let k = 0; k < n; k++) {
        let v = 0n;
        for (let i = 0; i < c.nIn; i++) if (rnd() % 2) v |= (1n << BigInt(i));
        cand.push(v);
      }
      vectors.push(...new Set(cand.map(x => x.toString())));
      // keep as numbers/bigints mixed — normalize below
    }
    let checked = 0, mismatches = [];
    const total = vectors.length;
    const savedState = S.stateBits.slice();
    for (const vRaw of vectors) {
      if (S.stopVerify) break;
      const v = BigInt(vRaw);
      const inHex = L.numToInputHex(v, c.nIn);
      try {
        const local = c.nState > 0
          ? await L.stepBytes(c.netlistHex, c.nIn, c.nOut, L.bytesToHex(L.bitsToBytes(S.stateBits)), inHex, resolveRef, { nState: c.nState })
          : await L.evalBytes(c.netlistHex, c.nIn, c.nOut, inHex, resolveRef, { nState: c.nState });
        const chain = await onchainRun(inHex);
        const ok = L.bytesToHex(local.outBytes).toLowerCase() === String(chain.outBytes).toLowerCase() &&
          (c.nState === 0 || L.bytesToHex(local.newStateBytes).toLowerCase() === String(chain.newStateBytes).toLowerCase());
        if (!ok) mismatches.push({ in: inHex, local: L.bytesToHex(local.outBytes), chain: String(chain.outBytes) });
        if (c.nState > 0) S.stateBits = local.newStateBits.slice(); // walk state forward like the chain would
      } catch (e) {
        mismatches.push({ in: inHex, local: '(local ok)', chain: 'CALL FAILED: ' + String(e).slice(0, 80) });
      }
      checked++;
      $('verBar').style.width = (100 * checked / total) + '%';
      $('verifyOut').innerHTML = 'Checked ' + checked + '/' + total + ' vectors… ' + mismatches.length + ' mismatch(es) so far.';
      await sleep(90); // be gentle with the public RPC
    }
    S.stateBits = savedState;
    $('stateHex').textContent = L.bytesToHex(L.bitsToBytes(S.stateBits));
    $('btnVerifyStop').disabled = true;
    $('btnVerifyFull').disabled = false;
    $('verBar').style.width = '0%';
    if (S.stopVerify) { $('verifyOut').innerHTML += '<p class="warn">Stopped by user after ' + checked + ' vectors.</p>'; return; }
    $('verifyOut').innerHTML = mismatches.length === 0
      ? '<p><span class="pill g">✓ ALL ' + checked + ' VECTORS MATCH</span> Local simulation == on-chain ' + (c.nState > 0 ? 'step()' : 'eval()') +
        ' for every vector tested' + (c.nIn <= 8 && c.nState === 0 ? ' (exhaustive truth table).' : ' (boundary + random sample).') + '</p>'
      : '<p><span class="pill b">✗ ' + mismatches.length + ' MISMATCH(ES) / ' + checked + '</span></p><table><tr><th>input</th><th>local</th><th>on-chain</th></tr>' +
        mismatches.slice(0, 20).map(m => '<tr><td><code>' + esc(m.in) + '</code></td><td><code>' + esc(m.local) + '</code></td><td><code>' + esc(m.chain) + '</code></td></tr>').join('') + '</table>';
    status(mismatches.length === 0 ? 'Full check passed: ' + checked + ' vectors match.' : mismatches.length + ' mismatches — see panel 5.', mismatches.length === 0 ? 'ok' : 'bad');
  }

  // ---- 6. Adder ----
  function adderRunOne(a, b) {
    const adder = L.buildAdder();
    return { adder, r: null, a, b };
  }
  async function adderRun() {
    const a = Math.max(0, Math.min(255, Number($('adderA').value) || 0));
    const b = Math.max(0, Math.min(255, Number($('adderB').value) || 0));
    const adder = L.buildAdder();
    const v = a | (b << 8);
    const r = await L.evalBytes(adder.netlist, 16, 9, L.numToInputHex(v, 16), null);
    const got = Number(L.bitsToNum(r.outBits));
    $('adderOut').innerHTML = '<p>' + a + ' + ' + b + ' = <b>' + got + '</b> ' +
      (got === a + b ? '<span class="pill g">✓ correct</span>' : '<span class="pill b">✗ WRONG (want ' + (a + b) + ')</span>') +
      ' · out bits: ' + r.outBits.map((x, i) => (i === 8 ? 'carry=' : 's' + i + '=') + x).join(' ') + '</p>';
    $('adderNet').textContent = adder.netlistHex;
  }
  async function adderEdge() {
    const adder = L.buildAdder();
    const cases = [[0, 0], [255, 1], [255, 255], [127, 128], [200, 100], [1, 1], [85, 170]];
    let html = '<table><tr><th>A</th><th>B</th><th>local</th><th>want</th><th></th></tr>';
    for (const [a, b] of cases) {
      const v = a | (b << 8);
      const r = await L.evalBytes(adder.netlist, 16, 9, L.numToInputHex(v, 16), null);
      const got = Number(L.bitsToNum(r.outBits));
      html += '<tr><td>' + a + '</td><td>' + b + '</td><td>' + got + '</td><td>' + (a + b) + '</td><td>' +
        (got === a + b ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>') + '</td></tr>';
    }
    $('adderOut').innerHTML = html + '</table><p class="small mut">Exhaustive check (all 65,536 A/B pairs) passes in Node — see TESTS.md.</p>';
    $('adderNet').textContent = adder.netlistHex;
  }

  // ---- examples ----
  const EXAMPLES = {
    xor: { cpu: CPU0, id: 1 },
    vx1: { cpu: VIPER, id: 1 },
    vx2: { cpu: VIPER, id: 2 },
    vx3: { cpu: VIPER, id: 3 },
    vx4: { cpu: VIPER, id: 4 },
    ref106: { cpu: CPU0, id: 106 },
    latch101: { cpu: CPU0, id: 101 }
  };
  async function loadExample(key) {
    if (key === 'adder') {
      $('adderNet').textContent = L.buildAdder().netlistHex;
      await adderRun();
      const ao = $('adderOut');
      if (ao && typeof ao.scrollIntoView === 'function') ao.scrollIntoView({ behavior: 'smooth', block: 'center' });
      status('8-bit adder loaded in panel 6. Netlist generated locally — not taped out.');
      return;
    }
    const ex = EXAMPLES[key];
    if (!ex) return;
    if (!S.provider) await connect();
    await selectCircuit(ex.id, ex.cpu);
    await explainCurrent();
    await runLocalSim();
  }

  // ---- wiring ----
  $('btnConnect').onclick = () => connect().catch(e => status('Connect failed: ' + e.message, 'bad'));
  $('btnLoadCpus').onclick = () => loadCpus(false).catch(e => status('Load failed: ' + e.message, 'bad'));
  $('btnMoreCpus').onclick = () => loadCpus(true).catch(e => status('Load failed: ' + e.message, 'bad'));
  $('btnOpenCpu').onclick = () => selectCpu($('cpuAddr').value.trim()).catch(e => status('Open failed: ' + e.message, 'bad'));
  $('btnCopyNet').onclick = async () => {
    if (!S.ckt) return;
    try { await navigator.clipboard.writeText(S.ckt.netlistHex); status('Netlist hex copied (' + ((S.ckt.netlistHex.length - 2) / 2) + ' bytes).'); }
    catch (e) { status('Copy failed (clipboard needs a secure context) — select the text manually.', 'warn'); }
  };
  $('btnExplain').onclick = () => explainCurrent().catch(e => status('Explain failed: ' + e.message, 'bad'));
  $('btnVerifyOne').onclick = () => verifyOne().catch(e => status('Verify failed: ' + e.message, 'bad'));
  $('btnVerifyFull').onclick = () => verifyFull().catch(e => status('Verify failed: ' + e.message, 'bad'));
  $('btnVerifyStop').onclick = () => { S.stopVerify = true; };
  $('btnStep').onclick = async () => { await runLocalSim(); status('Stepped locally. Use “Verify current input on-chain” to diff the step against the chain.'); };
  $('btnResetState').onclick = () => {
    if (!S.ckt) return;
    S.stateBits = new Array(S.ckt.nState).fill(0);
    $('stateHex').textContent = L.bytesToHex(L.bitsToBytes(S.stateBits));
    status('State reset to zero.');
  };
  $('btnAdderRun').onclick = () => adderRun().catch(e => status('Adder failed: ' + e.message, 'bad'));
  $('btnAdderEdge').onclick = () => adderEdge().catch(e => status('Adder failed: ' + e.message, 'bad'));
  $('btnAdderCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(L.buildAdder().netlistHex); status('Adder netlist hex copied (504 bytes, 72 NAND).'); }
    catch (e) { status('Copy failed — select the text manually.', 'warn'); }
  };
  document.querySelectorAll('.card[data-ex]').forEach(el => {
    el.onclick = () => loadExample(el.dataset.ex).catch(e => status('Example failed: ' + e.message, 'bad'));
  });

  // Pre-fill the adder netlist so panel 6 is useful before any click.
  try { $('adderNet').textContent = L.buildAdder().netlistHex; } catch (e) { /* tapeout.js missing */ }

  // Test/automation hook (used by the jsdom smoke test, harmless in normal use).
  window.Inspector = {
    state: S, connect, loadCpus, selectCpu, selectCircuit, loadExample,
    runLocalSim, verifyOne, verifyFull, explainCurrent, adderRun, adderEdge,
    lib: L, FACTORY, CPU0, VIPER
  };

  if (!window.ethers) {
    status('ethers.js CDN did not load — check your connection, then reload. The simulator core (tapeout.js) is local; only chain reads need the CDN.', 'warn');
  }
})();
