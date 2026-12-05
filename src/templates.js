export const LANGUAGES = {
  c: {
    id: 'c',
    label: 'C (GCC / GNU17)',
    standardLabel: 'C (GNU17)',
    filename: 'main.c',
    template: `#include <stdio.h>
#include <math.h>

int main(void) {
    printf("Hello, World!\\n");
    return 0;
}
`,
  },
  cpp: {
    id: 'cpp',
    label: 'C++ (G++ / GNU++20)',
    standardLabel: 'C++ (GNU++20)',
    filename: 'main.cpp',
    template: `#include <iostream>
#include <vector>

int main() {
    std::cout << "Hello, World!\\n";
    return 0;
}
`,
  },
};
