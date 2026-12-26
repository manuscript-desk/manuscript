export const STORAGE_BINDING_DIR = '.manuscript-storage'
export const SOURCE_SAVE_TEMP = /^\.manuscript-save-.*\.tmp$/i

export const isStorageArtifact = (name: string): boolean =>
  name.toLowerCase() === STORAGE_BINDING_DIR || SOURCE_SAVE_TEMP.test(name)

export const isStoragePath = (file: string): boolean => file.split('/').some(isStorageArtifact)
