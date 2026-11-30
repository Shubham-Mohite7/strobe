module mux4to1_1bit (
    input  wire d0,
    input  wire d1,
    input  wire d2,
    input  wire d3,
    input  wire s0,
    input  wire s1,
    output wire y
);
    wire not_s0, not_s1;
    wire t0, t1, t2, t3;

    assign not_s0 = ~s0;
    assign not_s1 = ~s1;

    assign t0 = d0 & not_s1 & not_s0; // sel == 00
    assign t1 = d1 & not_s1 & s0;     // sel == 01
    assign t2 = d2 & s1     & not_s0; // sel == 10
    assign t3 = d3 & s1     & s0;     // sel == 11

    assign y = t0 | t1 | t2 | t3;
endmodule