/** Variables that tell git which repository to use, whatever its working directory. Git sets them for every hook it runs, so a hook
 *  that starts tests or other git commands must drop them first. */
export const GIT_LOCATION_ENV_KEYS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX',
] as const;
