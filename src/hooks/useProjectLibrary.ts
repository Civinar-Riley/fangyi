import { useEffect, useRef, useState } from 'react';
import type { Project } from '../core/types';
import { clearProjects, deleteProject, getProject, listProjects, openProjectLibrary, saveProject, setActiveProject, type ProjectSummary } from '../core/projectDatabase';

export function useProjectLibrary(fallback: Project | null, reuse: (project: Project) => Project) {
  const [project, setProject] = useState(fallback);
  const projectRef = useRef(project);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [changing, setChanging] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [warning, setWarning] = useState('');
  const [savedAt, setSavedAt] = useState('');
  const reuseRef = useRef(reuse);
  reuseRef.current = reuse;
  const locked = useRef(true);
  const writes = useRef(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saved = useRef<Project | null>(null);

  const serialize = <T,>(operation: () => Promise<T>): Promise<T> => {
    const result = writes.current.then(operation);
    writes.current = result.then(() => undefined, () => undefined);
    return result;
  };
  const adopt = (next: Project | null) => {
    projectRef.current = next;
    setProject(next);
    setSavedAt('');
  };
  const refresh = async () => { setProjects(await listProjects()); };
  const persistSnapshot = async (snapshot: Project) => {
    await saveProject(snapshot);
    saved.current = snapshot;
    await refresh();
    if (projectRef.current === snapshot) {
      setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
      setSaveError('');
    }
  };
  const persist = () => {
    const snapshot = projectRef.current;
    if (locked.current || !snapshot) return Promise.resolve();
    clearTimeout(timer.current);
    return serialize(() => persistSnapshot(snapshot)).catch(error => {
      setSaveError((error as Error).message);
      throw error;
    });
  };

  useEffect(() => {
    let cancelled = false;
    void openProjectLibrary().then(result => {
      if (cancelled) return;
      const next = result.project ? reuseRef.current(result.project) : null;
      adopt(next);
      setProjects(result.projects);
      setWarning(result.warning);
    }).catch(error => {
      if (!cancelled) setSaveError((error as Error).message);
    }).finally(() => {
      if (!cancelled) { locked.current = false; setLoading(false); }
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (loading || changing || !project || saved.current === project) return;
    timer.current = setTimeout(() => { void persist().catch(() => {}); }, 350);
    return () => clearTimeout(timer.current);
  }, [project, loading, changing]);

  useEffect(() => {
    const flush = () => { void persist().catch(() => {}); };
    const hidden = () => { if (document.visibilityState === 'hidden') flush(); };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (projectRef.current && projectRef.current !== saved.current) {
        event.preventDefault();
        event.returnValue = '';
        flush();
      }
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);

  const transition = async (operation: () => Promise<void>) => {
    if (locked.current) throw new Error('正在读取或切换项目，请稍候。');
    locked.current = true;
    clearTimeout(timer.current);
    setChanging(true);
    try { await serialize(operation); }
    catch (error) { setSaveError((error as Error).message); throw error; }
    finally { locked.current = false; setChanging(false); }
  };
  const savePrevious = async () => {
    const previous = projectRef.current;
    if (previous) await persistSnapshot(previous);
  };
  const open = (id: string) => transition(async () => {
    await savePrevious();
    const stored = await getProject(id);
    if (!stored) throw new Error('这个项目已不存在，请刷新项目列表。');
    const next = reuseRef.current(stored);
    await setActiveProject(id);
    adopt(next);
    setSaveError('');
    await refresh();
  });
  const activate = (next: Project | null) => transition(async () => {
    await savePrevious();
    if (next) await saveProject(next);
    else await setActiveProject(null);
    saved.current = next;
    adopt(next);
    if (next) setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
    setSaveError('');
    await refresh();
  });
  const remove = (id: string) => transition(async () => {
    await deleteProject(id);
    if (projectRef.current?.id === id) { saved.current = null; adopt(null); }
    setSaveError('');
    await refresh();
  });
  const clear = () => transition(async () => {
    await clearProjects();
    saved.current = null;
    adopt(null);
    setProjects([]);
    setSaveError('');
  });
  const retry = () => projectRef.current ? persist() : transition(async () => {
    const result = await openProjectLibrary();
    adopt(result.project ? reuseRef.current(result.project) : null);
    setProjects(result.projects); setWarning(result.warning); setSaveError('');
  });
  const update = (next: Project | null) => {
    if (locked.current) return;
    adopt(next);
  };

  return { project, projectRef, projects, loading, changing, savedAt, saveError, warning, dismissWarning: () => setWarning(''), update, open, activate, remove, clear, refresh, persist, retry };
}
