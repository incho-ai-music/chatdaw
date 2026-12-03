#ifndef CHATDAW_AU_GUI_BRIDGE_H
#define CHATDAW_AU_GUI_BRIDGE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

int chatdaw_au_gui_open(uint32_t componentType,
                        uint32_t componentSubType,
                        uint32_t componentManufacturer,
                        const char *name,
                        const char *effectId,
                        const char *initialParametersJson,
                        char *errorMessage,
                        size_t errorCapacity);

int chatdaw_au_gui_close(char *errorMessage, size_t errorCapacity);
int chatdaw_au_gui_state(char *jsonBuffer, size_t bufferCapacity);
int chatdaw_au_gui_set_parameters_json(const char *parametersJson,
                                       char *errorMessage,
                                       size_t errorCapacity);
int chatdaw_au_gui_has_custom_view(uint32_t componentType,
                                   uint32_t componentSubType,
                                   uint32_t componentManufacturer);

#ifdef __cplusplus
}
#endif

#endif
