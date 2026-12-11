const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

const gpuEnvironments = {
  cuda: ['.venv-cuda', '.venv-cuda-legacy'],
  xpu: ['.venv-xpu'],
  rocm: ['.venv-rocm']
};
const labels = { cuda: 'NVIDIA CUDA', xpu: 'Intel XPU', rocm: 'AMD ROCm', cpu: 'CPU' };
const gpuOrder = ['cuda', 'rocm', 'xpu'];
const modes = ['auto', 'cpu', 'cuda-bf16', 'cuda-fp32', 'xpu-bf16', 'xpu-fp32', 'rocm-fp32'];

function createRuntimeManager(root, backend) {
  const cache = new Map();
  const unavailable = new Set();
  const environments = { ...gpuEnvironments, cpu: ['.venv', ...Object.values(gpuEnvironments).flat()] };
  const pythonPath = name => path.join(root, name, 'Scripts', 'python.exe');
  const installed = family => environments[family].map(pythonPath).filter(python => existsSync(python));

  function inspect(python, family) {
    return new Promise(resolve => {
      execFile(python, ['-B', path.join(backend, 'runtime_device.py'), family], {
        cwd: root, windowsHide: true, timeout: 25000,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
      }, (error, stdout) => {
        try {
          const output = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
          resolve({ devices: Array.isArray(output.devices) ? output.devices : [], error: output.error || '' });
        } catch {
          resolve({ devices: [], error: error?.killed ? '检测超时。' : '无法启动此运行环境，请检查 Python、依赖和显卡驱动。' });
        }
      });
    });
  }

  function inspectFamily(family) {
    const paths = installed(family);
    const key = paths.join('|');
    if (cache.get(family)?.key === key) return cache.get(family).promise;
    const promise = (async () => {
      let error = '';
      for (const python of paths) {
        const report = await inspect(python, family);
        if (report.devices.length) {
          return { family, python, devices: report.devices.sort((a, b) => (b.memoryMiB || 0) - (a.memoryMiB || 0)), error: '' };
        }
        error = report.error || error;
      }
      return { family, devices: [], error: error || (paths.length ? '未检测到可用设备。' : '运行环境未安装。') };
    })();
    cache.set(family, { key, promise });
    return promise;
  }

  function getInstalled() {
    return Object.fromEntries(Object.keys(environments).map(family => [family, installed(family).length > 0]));
  }

  async function detect() {
    cache.clear();
    unavailable.clear();
    const reports = await Promise.all([...gpuOrder, 'cpu'].map(inspectFamily));
    return Object.fromEntries(reports.map(({ family, devices, error }) => [family, { devices, error }]));
  }

  function pick(report, precision) {
    const device = report.devices.find(item => item[precision]);
    return device && {
      runtime: report.family === 'cpu' ? 'cpu' : report.family + '-' + precision,
      family: report.family, python: report.python, index: device.index, name: device.name
    };
  }

  const candidateKey = candidate => [candidate.runtime, candidate.python, candidate.index].join('|');

  async function* candidates(mode) {
    if (mode !== 'auto') {
      const [family, precision = 'fp32'] = mode.split('-');
      const report = await inspectFamily(family);
      const selected = pick(report, precision);
      if (!selected) throw new Error(labels[family] + ' 不可用。' +
        (report.error || '此设备不支持所选精度。') + ' 可在设置中改用自动模式。');
      yield selected;
      return;
    }
    for (const family of gpuOrder) {
      const report = await inspectFamily(family);
      for (const precision of ['bf16', 'fp32']) {
        const selected = pick(report, precision);
        if (selected && !unavailable.has(candidateKey(selected))) yield selected;
      }
    }
    const cpu = await inspectFamily('cpu');
    const selected = pick(cpu, 'fp32');
    if (selected) yield selected;
    else throw new Error('找不到可用的 CPU 运行环境。' + cpu.error + ' 请先运行 install_requirements_and_test_environment.cmd。');
  }

  return {
    getInstalled, detect, candidates,
    weightsPython: () => installed('cpu')[0],
    markUnavailable: candidate => unavailable.add(candidateKey(candidate))
  };
}

module.exports = { createRuntimeManager, modes };
