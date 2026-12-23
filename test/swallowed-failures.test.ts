import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain script, without types
import { swallowedIn, sweep } from '../scripts/check-swallowed-failures.mjs';
import { tempDir } from './helpers.js';

describe('the check of the failures dropped in silence', () => {
  it.each([
    ['ts', 'try { a(); } catch {}'], ['ts', 'try { a(); } catch (e) { /* nothing */ }'], ['mjs', 'try {\n  a();\n} catch {\n  // nothing\n}'],
    ['ts', 'a().catch(() => undefined);'], ['ts', 'a().catch((_) => ({}));'], ['ts', 'a().catch(() => {});'], ['js', 'a().catch(() => null)'], ['ts', 'a().catch(() => [])'],
    ['ts', 'try { a(); } catch { return undefined; }'], ['ts', 'try { a(); } catch { return null; }'], ['ts', 'try { a(); } catch (e) { return []; }'], ['ts', 'try { a(); } catch {\n  return false;\n}'], ['ts', 'try { a(); } catch { return; }'],
    ['ts', "try { a(); } catch { out.x = null; }"], ['ts', "try { a(); } catch { x = ''; }"], ['ts', 'a().catch(() => false)'],
    ['sh', 'install || true'], ['sh', 'install || echo "no"'], ['sh', 'x="$(a || true)"'], ['sh', 'set +e'],
    ['yml', 'run: npm test || exit 0'], ['yml', 'continue-on-error: true'], ['yml', 'continue-on-error: ${{ matrix.may }}'],
    ['ps1', 'try { a } catch { }'], ['ps1', 'Remove-Item x -ErrorAction SilentlyContinue'],
  ])('%s: %s', (extension, text) => expect(swallowedIn(text, extension)).toHaveLength(1));

  it.each([
    ['ts', 'try { a(); } catch { /* best-effort: a cache, told by doctor */ }'], ['ts', '// best-effort: a cache, told by doctor\na().catch(() => undefined);'],
    ['ts', 'try { a(); } catch (e) { report(e); }'], ['ts', 'a().catch((e) => e)'], ['ts', 'try { a(); } catch { x = null; told(); }'], ['ts', 'try { a(); } catch { continue; }'], ['ts', 'a().catch((e) => fail(e))'],
    ['sh', '# best-effort: the file may be gone\nrm x || true'], ['sh', 'install || fail "no"'], ['yml', 'continue-on-error: false'], ['yml', 'a || exit 1'],
  ])('leaves %s: %s', (extension, text) => expect(swallowedIn(text, extension)).toEqual([]));

  it('an annotation without its reason, or two lines above, is none', () => {
    expect(swallowedIn('a().catch(() => null); // best-effort:', 'ts')).toEqual([1]);
    expect(swallowedIn('// best-effort: x\nb();\na().catch(() => null);', 'ts')).toEqual([3]);
  });

  it('names the file and the line', () => {
    const root = tempDir();
    mkdirSync(join(root, 'src', 'deep'), { recursive: true });
    writeFileSync(join(root, 'src', 'deep', 'a.ts'), 'one();\ntry { a(); } catch {}\n');
    expect(sweep(root).found).toEqual([`${join('src', 'deep', 'a.ts')}:2: try { a(); } catch {}`]);
  });

  it('the repository has none', () => {
    const { files, found } = sweep(join(import.meta.dirname, '..'));
    expect(files.length).toBeGreaterThan(50);
    expect(found).toEqual([]);
  });
});
