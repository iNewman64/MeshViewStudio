import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const local = resolve('.benchmark-cache/wasm-toolchain/ziglang', process.platform === 'win32' ? 'zig.exe' : 'zig');
const zig = process.env.ZIG || (existsSync(local) ? local : 'zig');
const { lib_dir } = JSON.parse(execFileSync(zig, ['env'], { encoding: 'utf8' }));
const cache = resolve('.benchmark-cache/zig');
mkdirSync(cache, { recursive: true });
execFileSync(zig, [
  'cc', '-x', 'c++', '-nostdlib++', '-I', resolve(lib_dir, 'libcxx/include'),
  '-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_NONE', '-D_LIBCPP_HAS_NO_VENDOR_AVAILABILITY_ANNOTATIONS',
  '-D_LIBCPP_PSTL_CPU_BACKEND_SERIAL', '-D_LIBCPP_VERBOSE_ABORT(...)=__builtin_trap()',
  '-D_LIBCPP_HAS_NO_THREADS', '-D_LIBCPP_ABI_NAMESPACE=__1', '-D_LIBCPP_HAS_NO_EXCEPTIONS', '-D_LIBCPP_ABI_VERSION=1',
  '-target', 'wasm32-wasi', '-std=c++17', '-O3', '-ffp-contract=off', '-fno-exceptions',
  '-fno-rtti', '-mexec-model=reactor', '-Wl,-z,stack-size=1048576', '-Wl,--strip-all',
  '-Wl,--export=prepare', '-Wl,--export=analyze', '-Wl,--export=report',
  '-Wl,--export=summary', '-Inative', '-Inative/PublicAPI',
  ...readdirSync('native/algorithm').filter(f => f.endsWith('.cpp')).sort().map(f => 'native/algorithm/' + f),
  'native/bindings/wasm.cpp', '-o', 'src/audit/mesh.wasm',
], { stdio: 'inherit', env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: cache, ZIG_LOCAL_CACHE_DIR: cache } });
