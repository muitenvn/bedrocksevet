import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Folder,
  FileText,
  FileArchive,
  File,
  Upload,
  FolderPlus,
  FilePlus,
  Download,
  Trash2,
  Pencil,
  Save,
  X,
  RefreshCw,
  ChevronRight,
  Search,
  PackageOpen,
} from 'lucide-react';
import type { FileEntry } from '../../server/types';
import { api } from '../lib/api';

interface FileManagerViewProps {
  serverId: string;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function FileManagerView({ serverId, onNotify }: FileManagerViewProps) {
  const [currentPath, setCurrentPath] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  // Editor state
  const [editingFile, setEditingFile] = useState<{
    path: string;
    content: string;
    original: string;
  } | null>(null);
  const [savingFile, setSavingFile] = useState(false);

  // Dialog states
  const [createMode, setCreateMode] = useState<'file' | 'folder' | null>(null);
  const [newName, setNewName] = useState('');
  const [renamingEntry, setRenamingEntry] = useState<FileEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadDir = useCallback(
    async (targetPath: string) => {
      setLoading(true);
      try {
        const res = await api.listFiles(serverId, targetPath);
        setCurrentPath(res.path);
        setEntries(res.entries);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Không thể đọc thư mục.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [serverId, onNotify]
  );

  useEffect(() => {
    setEditingFile(null);
    setConfirmDeletePath(null);
    void loadDir('');
  }, [serverId, loadDir]);

  const breadcrumbs = useMemo(() => {
    if (!currentPath) return [];
    const parts = currentPath.split('/').filter(Boolean);
    return parts.map((label, idx) => ({
      label,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentPath]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, search]);

  const openFile = async (entry: FileEntry) => {
    if (entry.isDirectory) {
      await loadDir(entry.path);
      return;
    }
    if (!entry.editable) {
      onNotify('Tệp nhị phân không hỗ trợ sửa văn bản trực tiếp. Bạn có thể tải về máy.', 'error');
      return;
    }
    try {
      const res = await api.readFile(serverId, entry.path);
      setEditingFile({ path: res.path, content: res.content, original: res.content });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể mở tệp.', 'error');
    }
  };

  const handleSaveEditor = async () => {
    if (!editingFile) return;
    setSavingFile(true);
    try {
      await api.saveFile(serverId, editingFile.path, editingFile.content);
      setEditingFile({ ...editingFile, original: editingFile.content });
      onNotify(`Đã lưu tệp ${editingFile.path}`, 'success');
      await loadDir(currentPath);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lưu tệp thất bại.', 'error');
    } finally {
      setSavingFile(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim().replace(/^\/+/, '');
    if (!trimmed) return;
    const targetPath = currentPath ? `${currentPath}/${trimmed}` : trimmed;
    try {
      if (createMode === 'folder') {
        await api.createFolder(serverId, targetPath);
        onNotify(`Đã tạo thư mục "${trimmed}".`, 'success');
      } else {
        await api.saveFile(serverId, targetPath, '');
        onNotify(`Đã tạo tệp "${trimmed}".`, 'success');
        setEditingFile({ path: targetPath, content: '', original: '' });
      }
      setCreateMode(null);
      setNewName('');
      await loadDir(currentPath);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tạo mới thất bại.', 'error');
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingEntry || !renameValue.trim()) return;
    const parent = renamingEntry.path.includes('/')
      ? renamingEntry.path.slice(0, renamingEntry.path.lastIndexOf('/'))
      : '';
    const nextPath = parent ? `${parent}/${renameValue.trim()}` : renameValue.trim();
    try {
      await api.renameFile(serverId, renamingEntry.path, nextPath);
      onNotify('Đã đổi tên thành công.', 'success');
      setRenamingEntry(null);
      await loadDir(currentPath);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Đổi tên thất bại.', 'error');
    }
  };

  const handleDelete = async (relPath: string) => {
    try {
      await api.deleteFile(serverId, relPath);
      onNotify(`Đã xóa ${relPath}.`, 'success');
      setConfirmDeletePath(null);
      if (editingFile?.path === relPath) setEditingFile(null);
      await loadDir(currentPath);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Xóa thất bại.', 'error');
    }
  };

  const handleExtract = async (entry: FileEntry) => {
    try {
      const res = await api.extractArchive(serverId, entry.path);
      onNotify(`Đã giải nén ${res.extractedCount} tệp từ ${entry.name}.`, 'success');
      await loadDir(currentPath);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Giải nén thất bại.', 'error');
    }
  };

  const handleUploadChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const res = await api.uploadFiles(serverId, currentPath, files);
      onNotify(`Đã tải lên ${res.uploaded.length} tệp.`, 'success');
      await loadDir(currentPath);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tải lên thất bại.', 'error');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const isArchive = (name: string) =>
    /\.(zip|mcworld|mcpack|mcaddon)$/i.test(name);

  if (editingFile) {
    const dirty = editingFile.content !== editingFile.original;
    return (
      <div className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden flex flex-col">
        <div className="px-4 py-3 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="font-mono text-sm text-white truncate">{editingFile.path}</span>
            {dirty && <span className="text-xs text-amber-400">· Chưa lưu</span>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={savingFile || !dirty}
              onClick={handleSaveEditor}
              className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingFile ? 'Đang lưu...' : 'Lưu tệp'}</span>
            </button>
            <button
              type="button"
              onClick={() => setEditingFile(null)}
              className="h-9 px-3 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs text-slate-300 flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5" />
              <span>Quay lại</span>
            </button>
          </div>
        </div>
        <textarea
          value={editingFile.content}
          onChange={(e) => setEditingFile({ ...editingFile, content: e.target.value })}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              void handleSaveEditor();
            }
          }}
          spellCheck={false}
          className="w-full h-[540px] p-4 bg-[#080B0F] font-mono text-xs leading-relaxed text-slate-100 focus:outline-none resize-none"
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-[#121821] border border-white/[0.08] rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        {/* Breadcrumb */}
        <div className="flex items-center flex-wrap gap-1 text-sm min-w-0">
          <button
            type="button"
            onClick={() => void loadDir('')}
            className="px-2 py-1 rounded hover:bg-white/[0.06] font-mono text-xs text-slate-300 hover:text-white transition-colors"
          >
            /thư-mục-gốc
          </button>
          {breadcrumbs.map((crumb) => (
            <React.Fragment key={crumb.path}>
              <ChevronRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              <button
                type="button"
                onClick={() => void loadDir(crumb.path)}
                className="px-2 py-1 rounded hover:bg-white/[0.06] font-mono text-xs text-slate-200 hover:text-white transition-colors truncate max-w-[180px]"
              >
                {crumb.label}
              </button>
            </React.Fragment>
          ))}
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Lọc tệp..."
              className="h-9 pl-8 pr-3 w-40 sm:w-48 rounded-lg bg-[#0B0F14] border border-white/[0.1] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleUploadChange}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="h-9 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{uploading ? 'Đang tải lên...' : 'Tải tệp lên'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setCreateMode('file');
              setNewName('');
            }}
            className="h-9 px-3 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <FilePlus className="w-3.5 h-3.5" />
            <span>Tệp mới</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setCreateMode('folder');
              setNewName('');
            }}
            className="h-9 px-3 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-xs text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>Thư mục mới</span>
          </button>
          <button
            type="button"
            onClick={() => void loadDir(currentPath)}
            aria-label="Làm mới"
            className="h-9 w-9 rounded-lg border border-white/[0.1] hover:bg-white/[0.06] text-slate-300 flex items-center justify-center transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Inline create bar */}
      {createMode && (
        <form
          onSubmit={handleCreateSubmit}
          className="bg-[#121821] border border-emerald-500/35 rounded-xl p-3.5 flex flex-wrap items-center gap-2.5"
        >
          <span className="text-xs font-medium text-emerald-300">
            {createMode === 'folder' ? 'Tên thư mục mới:' : 'Tên tệp mới:'}
          </span>
          <input
            type="text"
            autoFocus
            required
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={createMode === 'folder' ? 'ví-dụ-thư-mục' : 'notes.txt hoặc custom.json'}
            className="flex-1 min-w-[200px] h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
          />
          <button
            type="submit"
            className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white"
          >
            Tạo
          </button>
          <button
            type="button"
            onClick={() => setCreateMode(null)}
            className="h-9 px-3 rounded-lg border border-white/[0.1] text-xs text-slate-300 hover:bg-white/[0.05]"
          >
            Hủy
          </button>
        </form>
      )}

      {/* Inline rename bar */}
      {renamingEntry && (
        <form
          onSubmit={handleRenameSubmit}
          className="bg-[#121821] border border-amber-500/35 rounded-xl p-3.5 flex flex-wrap items-center gap-2.5"
        >
          <span className="text-xs font-medium text-amber-300">
            Đổi tên &ldquo;{renamingEntry.name}&rdquo; thành:
          </span>
          <input
            type="text"
            autoFocus
            required
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            className="flex-1 min-w-[200px] h-9 px-3 rounded-lg bg-[#0B0F14] border border-white/[0.1] font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
          />
          <button
            type="submit"
            className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white"
          >
            Lưu tên mới
          </button>
          <button
            type="button"
            onClick={() => setRenamingEntry(null)}
            className="h-9 px-3 rounded-lg border border-white/[0.1] text-xs text-slate-300 hover:bg-white/[0.05]"
          >
            Hủy
          </button>
        </form>
      )}

      {/* File Table */}
      <div className="bg-[#121821] border border-white/[0.08] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/[0.08] text-xs text-slate-400 bg-[#0E131B]">
                <th className="py-2.5 px-4 font-medium">Tên tệp / Thư mục</th>
                <th className="py-2.5 px-4 font-medium text-right w-28">Kích thước</th>
                <th className="py-2.5 px-4 font-medium w-44 hidden md:table-cell">Cập nhật lúc</th>
                <th className="py-2.5 px-4 font-medium text-right w-56">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] text-sm">
              {currentPath && (
                <tr className="hover:bg-white/[0.03] transition-colors">
                  <td colSpan={4} className="py-2.5 px-4">
                    <button
                      type="button"
                      onClick={() => {
                        const parent = currentPath.includes('/')
                          ? currentPath.slice(0, currentPath.lastIndexOf('/'))
                          : '';
                        void loadDir(parent);
                      }}
                      className="flex items-center gap-2.5 text-xs font-mono text-slate-400 hover:text-white"
                    >
                      <Folder className="w-4 h-4 text-slate-500" />
                      <span>.. (Quay lên thư mục cha)</span>
                    </button>
                  </td>
                </tr>
              )}

              {loading ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-xs text-slate-500">
                    Đang tải danh sách tệp...
                  </td>
                </tr>
              ) : filteredEntries.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-xs text-slate-500">
                    Thư mục trống hoặc không có tệp khớp với từ khóa tìm kiếm.
                  </td>
                </tr>
              ) : (
                filteredEntries.map((entry) => {
                  const Icon = entry.isDirectory
                    ? Folder
                    : isArchive(entry.name)
                    ? FileArchive
                    : entry.editable
                    ? FileText
                    : File;

                  return (
                    <tr key={entry.path} className="hover:bg-white/[0.03] transition-colors">
                      <td className="py-2.5 px-4">
                        <button
                          type="button"
                          onClick={() => void openFile(entry)}
                          className="flex items-center gap-2.5 text-left group min-w-0"
                        >
                          <Icon
                            className={`w-4 h-4 shrink-0 ${
                              entry.isDirectory
                                ? 'text-amber-400'
                                : entry.editable
                                ? 'text-emerald-400'
                                : 'text-slate-400'
                            }`}
                          />
                          <span className="font-mono text-xs text-slate-200 group-hover:text-white truncate">
                            {entry.name}
                          </span>
                        </button>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs text-slate-400">
                        {entry.isDirectory ? '—' : formatBytes(entry.size)}
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-slate-500 hidden md:table-cell">
                        {new Date(entry.modifiedAt).toLocaleString('vi-VN', { hour12: false })}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {confirmDeletePath === entry.path ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleDelete(entry.path)}
                              className="h-7 px-2.5 rounded bg-red-600 hover:bg-red-500 text-xs text-white font-medium"
                            >
                              Xác nhận xóa
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePath(null)}
                              className="h-7 px-2 rounded bg-white/[0.06] text-xs text-slate-300"
                            >
                              Hủy
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            {!entry.isDirectory && isArchive(entry.name) && (
                              <button
                                type="button"
                                title="Giải nén tại đây"
                                onClick={() => void handleExtract(entry)}
                                className="h-8 w-8 rounded-md hover:bg-white/[0.08] text-slate-400 hover:text-emerald-300 flex items-center justify-center transition-colors"
                              >
                                <PackageOpen className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              title="Đổi tên"
                              onClick={() => {
                                setRenamingEntry(entry);
                                setRenameValue(entry.name);
                              }}
                              className="h-8 w-8 rounded-md hover:bg-white/[0.08] text-slate-400 hover:text-white flex items-center justify-center transition-colors"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              title={entry.isDirectory ? 'Tải thư mục (.zip)' : 'Tải tệp về'}
                              onClick={() =>
                                void api
                                  .downloadFile(
                                    serverId,
                                    entry.path,
                                    entry.isDirectory ? `${entry.name}.zip` : entry.name
                                  )
                                  .catch((err) =>
                                    onNotify(
                                      err instanceof Error ? err.message : 'Tải xuống thất bại.',
                                      'error'
                                    )
                                  )
                              }
                              className="h-8 w-8 rounded-md hover:bg-white/[0.08] text-slate-400 hover:text-white flex items-center justify-center transition-colors"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                            {entry.path !== 'bedrock_server' && (
                              <button
                                type="button"
                                title="Xóa"
                                onClick={() => setConfirmDeletePath(entry.path)}
                                className="h-8 w-8 rounded-md hover:bg-red-500/15 text-slate-400 hover:text-red-400 flex items-center justify-center transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
