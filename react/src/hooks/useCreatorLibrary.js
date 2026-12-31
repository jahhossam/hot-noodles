import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { creatorLibraryApi, isCreatorLibraryEnabled } from '../lib/creatorLibraryApi'

export function useCreatorLibraryCatalogue(creatorId, options = {}) {
  return useQuery({
    queryKey: ['creator-library', creatorId, 'catalogue', options.cursor || null],
    queryFn: ({ signal }) => creatorLibraryApi.catalogue(creatorId, { ...options, signal }),
    enabled: isCreatorLibraryEnabled && Boolean(creatorId) && options.enabled !== false,
  })
}

export function useCreatorLibraryMembership(creatorId, options = {}) {
  return useQuery({
    queryKey: ['creator-library', creatorId, 'membership'],
    queryFn: ({ signal }) => creatorLibraryApi.membership(creatorId, { signal }),
    enabled: isCreatorLibraryEnabled && Boolean(creatorId) && options.enabled !== false,
  })
}

export function useCreatorLibraryAccessAudit(creatorId, options = {}) {
  return useQuery({
    queryKey: ['creator-library', creatorId, 'access-audit', options.before || null],
    queryFn: ({ signal }) => creatorLibraryApi.accessAudit(creatorId, { ...options, signal }),
    enabled: isCreatorLibraryEnabled && Boolean(creatorId) && options.enabled !== false,
  })
}


export function useCreatorLibraryUploadStatus(uploadId) {
  return useQuery({
    queryKey: ['creator-library', 'uploads', uploadId],
    queryFn: ({ signal }) => creatorLibraryApi.uploadStatus(uploadId, { signal }),
    enabled: isCreatorLibraryEnabled && Boolean(uploadId),
    refetchInterval: query => {
      const state = query.state.data?.upload?.state
      return ['created', 'uploading', 'uploaded', 'processing'].includes(state) ? 3000 : false
    },
  })
}

export function useCreatorLibraryUpload(creatorId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ file, onProgress, options }) =>
      creatorLibraryApi.uploadVideo(creatorId, file, onProgress, options),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['creator-library', creatorId, 'uploads'] })
      queryClient.invalidateQueries({ queryKey: ['creator-library', creatorId, 'catalogue'] })
    },
  })
}

export function useCreatorLibraryMembershipAction(creatorId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ memberId, action, reason }) =>
      creatorLibraryApi.setMembership(creatorId, memberId, action, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['creator-library', creatorId, 'membership'] })
      queryClient.invalidateQueries({ queryKey: ['creator-library', creatorId, 'catalogue'] })
    },
  })
}
